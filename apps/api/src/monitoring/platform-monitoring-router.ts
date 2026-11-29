import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { getCatalogEntry, platformCollectionSource, platformFreshnessLimitSeconds } from "./catalog.js";
import type { CatalogFilters, MetricUnit, QueryRequest, QueryResult } from "./contracts.js";
import type { MonitoringConfig } from "./config.js";
import { validateQuery } from "./validation.js";
import { ApiError } from "../utils/api-error.js";
import { successResponse } from "../utils/api-response.js";

const groups = {
  overview: ["platform.targets_up", "platform.infra_backend_up", "platform.infra_freshness_seconds",
    "platform.worker_available", "platform.health_monitoring_enabled", "platform.automatic_recovery_enabled"],
  api: ["app.request_rate", "app.error_rate", "app.latency_p50", "app.latency_p95", "app.latency_p99", "app.in_flight"],
  workers: ["platform.worker_available", "worker.jobs_total", "worker.job_duration_p95", "worker.in_flight", "worker.stalls"],
  queues: ["queue.jobs", "queue.collection_success", "queue.freshness_seconds"],
  postgresql: ["infra.postgres_connections", "infra.postgres_database_size_bytes",
    "infra.postgres_cache_hit_ratio", "infra.postgres_transaction_rate", "platform.infra_backend_up", "platform.infra_freshness_seconds"],
  redis: ["infra.redis_memory_bytes", "infra.redis_connected_clients",
    "infra.redis_command_rate", "infra.redis_cache_hit_ratio", "platform.infra_backend_up", "platform.infra_freshness_seconds"],
  "health-recovery": ["health.checks_total", "health.check_duration_p95", "health.batch_total",
    "recovery.attempts_total", "recovery.duration_p95"],
} as const;

const queues = ["deployment", "build", "runtime", "rollback", "diagnostic"] as const;
const jobTypes = [...queues, "start", "stop", "restart", "recover", "other"] as const;
const states = ["waiting", "active", "delayed", "failed", "completed", "prioritized", "waiting-children"] as const;
const backends = ["docker", "postgres", "redis"] as const;
const scrapeJobs = ["prometheus", "cloudpilot-api", "cloudpilot-worker", "cloudpilot-containers", "cloudpilot-postgres", "cloudpilot-redis"] as const;
const outcomes = ["succeeded", "domain_failed", "cancelled", "skipped", "other", "error", "healthy", "unhealthy",
  "failed", "timeout", "stale", "rejected", "completed", "degraded", "success", "backoff", "no_work", "passed", "infrastructure_error", "SUCCEEDED", "FAILED"] as const;
const routeLabel = z.string().regex(/^[A-Za-z0-9/_.:\-]{1,160}$/);
const millis = z.string().regex(/^[1-9]\d{12}$/).transform(Number);
const input = z.strictObject({
  metric: z.string().regex(/^[a-z][a-z0-9_.]{0,79}$/).optional(),
  startMs: millis.optional(), endMs: millis.optional(),
  stepSeconds: z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).optional(),
  route: routeLabel.optional(), queue: z.enum(queues).optional(),
  jobType: z.enum(jobTypes).optional(), state: z.enum(states).optional(),
  trigger: z.enum(["MANUAL", "AUTOMATIC"]).optional(), outcome: z.enum(outcomes).optional(),
});

const filterKeys: Readonly<Record<string, readonly string[]>> = {
  "app.request_rate": ["route"], "app.error_rate": ["route"],
  "queue.jobs": ["queue", "state"], "worker.jobs_total": ["queue", "jobType", "outcome"],
  "worker.job_duration_p95": ["queue", "jobType", "outcome"], "worker.in_flight": ["queue", "jobType"],
  "worker.stalls": ["queue"], "health.checks_total": ["outcome"], "health.check_duration_p95": ["outcome"],
  "health.batch_total": ["outcome"], "recovery.attempts_total": ["trigger", "outcome"],
  "recovery.duration_p95": ["trigger", "outcome"],
};

const safeLabels = z.object({
  job: z.enum(scrapeJobs).optional(), route: routeLabel.optional(), backend: z.enum(backends).optional(),
  queue: z.enum(queues).optional(), job_type: z.enum(jobTypes).optional(), state: z.enum(states).optional(),
  trigger: z.enum(["MANUAL", "AUTOMATIC"]).optional(), outcome: z.enum(outcomes).optional(),
  attempt: z.enum(["first", "subsequent"]).optional(), action: z.enum(["start", "stop", "restart", "recover", "RESTART"]).optional(),
});
const labelSchemas = Object.entries(safeLabels.shape);

export type PlatformMetric = {
  id: string;
  unit: MetricUnit | null;
  availability: "available" | "empty" | "disabled" | "stale" | "unavailable" | "timeout" | "busy" | "unsupported";
  evaluationTimeMs: number;
  freshness: { maxCollectionAgeSeconds: number; collectionAgeSeconds: number | null } | null;
  series: { labels: Record<string, string>; points: { evaluationTimestampMs: number; value: number | null }[] }[];
};

export function platformQueryLimits(config: MonitoringConfig): MonitoringConfig {
  return {
    ...config,
    queryTimeoutMs: Math.min(config.queryTimeoutMs, 4000),
    maxConcurrentQueries: Math.min(config.maxConcurrentQueries, 4),
    maxRangeSeconds: Math.min(config.maxRangeSeconds, 604_800),
    maxPoints: Math.min(config.maxPoints, 1000),
    maxSeries: Math.min(config.maxSeries, 100),
    maxResponseBytes: Math.min(config.maxResponseBytes, 2_097_152),
  };
}

function safeSeries(result: QueryResult): PlatformMetric["series"] {
  if (result.status !== "ok") return [];
  return result.series.map((series) => {
    const labels: Record<string, string> = {};
    for (const [key, schema] of labelSchemas) {
      if (series.labels[key] !== undefined && schema.safeParse(series.labels[key]).success) labels[key] = series.labels[key]!;
    }
    return { labels, points: series.points.map((point) => ({
      evaluationTimestampMs: point.timestampMs, value: point.value,
    })) };
  });
}

const denied = () => new ApiError(403, "Platform monitoring access is forbidden.", "FORBIDDEN");
const invalid = () => new ApiError(400, "Invalid platform monitoring query.", "VALIDATION_ERROR");

export function createPlatformMonitoringRouter(deps: {
  authenticate: RequestHandler;
  authorize(sessionId: string, userId: string): Promise<boolean>;
  query(request: QueryRequest): Promise<QueryResult>;
  config: MonitoringConfig;
  enabled: boolean;
  clock?: () => number;
}) {
  const router = Router();
  const clock = deps.clock ?? Date.now;
  let inFlight = 0;

  for (const [group, ids] of Object.entries(groups)) {
    router.get(`/platform/${group}`, (_req, res, next) => {
      res.set("Cache-Control", "private, no-store");
      next();
    }, deps.authenticate, async (req, res) => {
      const { userId, sessionId } = req;
      if (!userId || !sessionId) throw new ApiError(401, "Authentication required.", "UNAUTHORIZED");
      if (!deps.config.enabled || !deps.enabled) {
        throw new ApiError(503, "Platform monitoring is disabled.", "MONITORING_DISABLED");
      }
      if (inFlight >= 4) throw new ApiError(503, "Platform monitoring is busy.", "MONITORING_BUSY");
      inFlight++;
      const abort = new AbortController();
      const disconnect = () => abort.abort();
      res.once("close", disconnect);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          abort.abort();
          reject(new ApiError(504, "Platform monitoring timed out.", "MONITORING_TIMEOUT"));
        }, 10_000);
      });
      const work = (async () => {
        if (!await deps.authorize(sessionId, userId)) throw denied();
        const parsed = input.safeParse(req.query);
        if (!parsed.success) throw invalid();
        const { metric, startMs, endMs, stepSeconds, ...filters } = parsed.data;
        const now = clock();
        const hasRange = startMs !== undefined || endMs !== undefined || stepSeconds !== undefined;
        if (hasRange && (startMs === undefined || endMs === undefined || stepSeconds === undefined ||
            startMs > endMs || endMs > now || !metric)) throw invalid();
        if (!metric && group !== "overview") throw invalid();
        const requested: readonly string[] = metric ? [metric] : ids;
        const selected = requested.filter((id) => (ids as readonly string[]).includes(id) && getCatalogEntry(id)?.scope === "platform");
        if (selected.length !== requested.length) {
          if (!await deps.authorize(sessionId, userId)) throw denied();
          return requested.map((id): PlatformMetric => ({
            id, unit: null, availability: "unsupported", evaluationTimeMs: now, freshness: null, series: [],
          }));
        }

        const queryAuthorized = async (request: QueryRequest) => {
          if (!await deps.authorize(sessionId, userId)) throw denied();
          abort.signal.throwIfAborted();
          return deps.query(request);
        };
        const output: PlatformMetric[] = [];
        for (const id of selected) {
          if (Object.keys(filters).some((key) => !filterKeys[id]?.includes(key))) throw invalid();
          const backend = group === "postgresql" ? "postgres" : group === "redis" ? "redis" : undefined;
          const queryFilters = { ...filters, ...(backend ? { backend } : {}) } as CatalogFilters;
          const request = startMs !== undefined && endMs !== undefined && stepSeconds !== undefined
            ? { id, startMs, endMs, stepSeconds, filters: queryFilters, signal: abort.signal }
            : { id, timeMs: now, filters: queryFilters, signal: abort.signal };
          try { validateQuery(request, deps.config, now); } catch { throw invalid(); }
          if (abort.signal.aborted) throw abort.signal.reason;
          const result = await queryAuthorized(request);
          const series = safeSeries(result);
          const source = platformCollectionSource(id);
          let availability: PlatformMetric["availability"] =
            result.status === "ok" ? series.some((item) => item.points.some((point) => point.value !== null)) ? "available" : "empty" :
              result.status === "invalid_upstream" || result.status === "invalid_request" ? "unavailable" : result.status;
          let freshness: PlatformMetric["freshness"] = null;
          if (source) {
            freshness = { maxCollectionAgeSeconds: platformFreshnessLimitSeconds, collectionAgeSeconds: null };
            if (!hasRange && (availability === "empty" || availability === "available")) {
              if (abort.signal.aborted) throw abort.signal.reason;
              const evidence = await queryAuthorized({
                id: source === "queue" ? "queue.freshness_seconds" : "platform.infra_freshness_seconds",
                timeMs: now, ...(source === "queue" ? {} : { filters: { backend: source } }), signal: abort.signal,
              });
              const ages = evidence.status === "ok" ? evidence.series.flatMap((item) =>
                item.points.map((point) => point.value).filter((age): age is number => age !== null && age >= 0)) : [];
              if (ages.length === 1 && result.series.length <= 1) freshness.collectionAgeSeconds = ages[0] ?? null;
              if (availability === "empty") availability = ages.length && ages.every((age) => age > platformFreshnessLimitSeconds)
                ? "stale" : "unavailable";
            }
          }
          output.push({ id, unit: getCatalogEntry(id)!.unit, availability, evaluationTimeMs: now, freshness,
            series: availability === "available" || availability === "empty" ? series : [] });
        }

        if (!await deps.authorize(sessionId, userId)) throw denied();
        return output;
      })().finally(() => { inFlight--; });

      try {
        const observations = await Promise.race([work, deadline]);
        if (abort.signal.aborted) return;
        res.json(successResponse({ group, metrics: observations }));
      } finally {
        clearTimeout(timer);
        res.off("close", disconnect);
      }
    });
  }
  return router;
}
