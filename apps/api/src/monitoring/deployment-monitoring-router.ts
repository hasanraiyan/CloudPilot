import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { deploymentMonitoringMetrics, MAX_OBSERVATION_AGE_MS, type DeploymentMetricsService } from "./deployment-metrics.js";
import { ApiError } from "../utils/api-error.js";
import { successResponse } from "../utils/api-response.js";

const path = "/:projectId/deployments/:deploymentId/monitoring";
const ids = z.strictObject({ projectId: z.uuid(), deploymentId: z.uuid() });
const metric = z.string().min(1).max(80);
const millis = z.string().regex(/^[1-9]\d{12}$/).transform(Number);
const currentQuery = z.strictObject({ metric });
const historyQuery = z.strictObject({ metric, startMs: millis, endMs: millis });
const noQuery = z.strictObject({});
const metrics = deploymentMonitoringMetrics();
const maxRangeMs = 1_200_000;
const freshnessMs = MAX_OBSERVATION_AGE_MS;
const historyLimits = { maxRangeMs, cadenceSeconds: 10, maxRecords: 120, maxUpstreamBytes: 98_304, durable: false } as const;

const unit = z.enum(["count", "bytes", "ratio", "percentage"]);
const responsePoint = z.strictObject({ timestampMs: z.number().int().positive(), value: z.number().nullable() });
export const deploymentMetricResponse = z.strictObject({
  status: z.enum(["available", "empty"]),
  metric,
  unit,
  segments: z.array(z.strictObject({ points: z.array(responsePoint).min(1).max(120) })).max(120),
}).refine((response) => response.segments.reduce((total, segment) => total + segment.points.length, 0) <= 120);
export type DeploymentMetricResponse = z.infer<typeof deploymentMetricResponse>;
const descriptor = z.strictObject({ id: metric, unit });
export const deploymentMonitoringOverview = z.strictObject({
  availability: z.enum(["available", "empty", "unavailable", "stale", "missing_runtime"]),
  latestObservationMs: z.number().int().positive().nullable(),
  freshnessMs: z.literal(freshnessMs),
  metrics: z.strictObject({ current: z.array(descriptor).max(4), history: z.array(descriptor).max(5) }),
  history: z.strictObject({
    maxRangeMs: z.literal(maxRangeMs), cadenceSeconds: z.literal(10), maxRecords: z.literal(120),
    maxUpstreamBytes: z.literal(98_304), durable: z.literal(false), enabled: z.boolean(),
  }),
});
export type DeploymentMonitoringOverview = z.infer<typeof deploymentMonitoringOverview>;

const hidden = () => new ApiError(404, "Deployment not found.", "NOT_FOUND");
const unavailable = () => new ApiError(503, "Monitoring data is unavailable.", "MONITORING_UNAVAILABLE");
const unauthorized = () => new ApiError(401, "Authentication required.", "UNAUTHORIZED");

export function createDeploymentMonitoringRouter(deps: {
  authenticate: RequestHandler;
  activeWorkspace(sessionId: string, userId: string): Promise<string | null>;
  query: DeploymentMetricsService["query"];
  enabled: boolean;
  historicalEnabled: boolean;
  clock?: () => number;
}) {
  const router = Router();
  const clock = deps.clock ?? Date.now;
  let inFlight = 0;

  for (const kind of ["overview", "current", "history"] as const) {
    router.get(`${path}/${kind}`, (_req, res, next) => {
      res.set("Cache-Control", "private, no-store");
      next();
    }, deps.authenticate, async (req, res) => {
      const { userId, sessionId } = req;
      if (!userId || !sessionId) throw unauthorized();
      if (!deps.enabled || (kind === "history" && !deps.historicalEnabled)) {
        throw new ApiError(503, "Deployment monitoring is disabled.", "MONITORING_DISABLED");
      }
      const coordinates = ids.safeParse(req.params);
      if (!coordinates.success) throw hidden();

      const badQuery = () => new ApiError(400, "Invalid monitoring query.", "VALIDATION_ERROR");
      let selection = "infra.container_running";
      let range: z.infer<typeof historyQuery> | undefined;
      if (kind === "history") {
        const parsed = historyQuery.safeParse(req.query);
        if (!parsed.success) throw badQuery();
        range = parsed.data;
        selection = range.metric;
      } else if (kind === "current") {
        const parsed = currentQuery.safeParse(req.query);
        if (!parsed.success) throw badQuery();
        selection = parsed.data.metric;
      } else if (!noQuery.safeParse(req.query).success) {
        throw badQuery();
      }
      if (range && (range.startMs > range.endMs || range.endMs > clock() || range.endMs - range.startMs > maxRangeMs)) {
        throw new ApiError(400, "Invalid monitoring time range.", "VALIDATION_ERROR");
      }

      if (inFlight >= 4) throw unavailable();
      inFlight++;
      const abort = new AbortController();
      const disconnect = () => abort.abort();
      res.once("close", disconnect);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { abort.abort(); reject(unavailable()); }, 10_000);
      });
      const work = (async () => {
        const workspaceId = await deps.activeWorkspace(sessionId, userId);
        if (!workspaceId) throw hidden();
        const supported = (kind === "history" ? metrics.history : metrics.current).find((item) => item.id === selection);
        if (abort.signal.aborted) throw unavailable();
        const id = selection;
        const result = await deps.query(userId, { workspaceId, ...coordinates.data }, range
          ? { id, startMs: range.startMs, endMs: range.endMs, stepSeconds: 10, signal: abort.signal }
          : { id, signal: abort.signal });
        if (result.kind === "denied") throw result.code === "unauthenticated" ? unauthorized() : hidden();
        if (abort.signal.aborted) throw unavailable();
        if (await deps.activeWorkspace(sessionId, userId) !== workspaceId) throw hidden();
        if (!supported) throw new ApiError(400, "Monitoring metric is unsupported.",
          kind === "history" ? "UNSUPPORTED_HISTORICAL_METRIC" : "UNSUPPORTED_METRIC");

        const availability = result.kind === "result"
          ? result.result.series.some((segment) => segment.points.some((point) => point.value !== null)) ? "available" : "empty"
          : result.kind === "identity" && result.availability === "missing_runtime" ? "missing_runtime"
          : result.kind === "identity" && result.availability === "stale_identity" ? "stale"
          : "unavailable";

        if (kind === "overview") {
          const overview = deploymentMonitoringOverview.safeParse({
            availability,
            latestObservationMs: result.kind === "result" ? result.result.series[0]?.points[0]?.timestampMs ?? null : null,
            freshnessMs, metrics, history: { ...historyLimits, enabled: deps.historicalEnabled },
          });
          if (!overview.success) throw unavailable();
          return overview.data;
        }
        if (availability === "unavailable") throw unavailable();
        if (availability === "stale") throw new ApiError(503, "Monitoring observations are stale.", "MONITORING_STALE");
        if (availability === "missing_runtime") throw new ApiError(404, "No current monitoring runtime.", "MONITORING_RUNTIME_MISSING");
        if (result.kind !== "result") throw unavailable();
        const parsed = deploymentMetricResponse.safeParse({
          status: availability,
          metric: selection,
          unit: supported.unit,
          segments: result.result.series.map((segment) => ({
            points: segment.points.map(({ timestampMs, value }) => ({ timestampMs, value })),
          })),
        });
        if (!parsed.success) throw unavailable();
        return parsed.data;
      })().finally(() => { inFlight--; });
      try {
        const data = await Promise.race([work, deadline]);
        if (!abort.signal.aborted) res.json(successResponse(data));
      } finally {
        clearTimeout(timer);
        res.off("close", disconnect);
      }
    });
  }
  return router;
}
