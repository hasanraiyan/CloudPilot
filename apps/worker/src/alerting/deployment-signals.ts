/**
 * CloudPilot — Trusted deployment signal collectors (Phase 5.9.7.B.2)
 *
 * These reuse the trusted collector observation contract and DB runtime identity
 * (containerId/name/attempt + 10s freshness) rather than slot-only Prometheus
 * metrics. The pure mappers are unit-tested; the collectors fail closed
 * (available:false, zero observations) when the collector is not configured or
 * the observation is missing/stale/conflicting — never a fabricated zero.
 *
 * Live HTTP wiring is config-gated (collector token file + port). When no
 * collector is configured the registry is empty and deployment-scoped targets
 * resolve to "no collector" → INSUFFICIENT_DATA.
 */

import type { AlertCategory, MetricObservation } from "@cloudpilot/alerting";
import { unavailableSignal, type CollectInput, type CollectedSignal, type SignalCollector, type CollectorRegistry, createCollectorRegistry } from "./adapters.js";
import type { SqlClient } from "./db.js";
import { boundedAlertJson } from "./prometheus-source.js";
import { z } from "zod";

/** Minimal trusted observation (subset of the collector contract). */
export interface TrustedObservation {
  workspaceId?: string;
  projectId?: string;
  deploymentId?: string;
  runtimeInstanceId: string;
  attempt: number;
  containerId: string;
  collectedAtMs: number;
  collectorIncarnation?: string;
  assignmentIncarnation?: string;
  dockerStartedAt?: string;
  values: { running: 0 | 1; usage?: number | undefined; limit?: number | undefined; utilization?: number | undefined };
}
export interface TrustedHistoryRow {
  workspaceId?: string;
  projectId?: string;
  deploymentId?: string;
  runtimeInstanceId: string;
  attempt: number;
  containerId: string;
  collectedAtMs: number;
  collectorIncarnation?: string;
  assignmentIncarnation?: string;
  dockerStartedAt?: string;
  cpuNs?: number | undefined;
  values: { running: 0 | 1 };
}

export interface ObservationSource {
  read(): Promise<readonly TrustedObservation[] | null>;
  readHistory(runtimeId: string, fromMs: number, toMs: number): Promise<readonly TrustedHistoryRow[] | null>;
}

const collectorRow = z.object({
  runtimeInstanceId: z.uuid(), workspaceId: z.uuid(), projectId: z.uuid(), deploymentId: z.uuid(),
  attempt: z.number().int().positive(), containerId: z.string().regex(/^[a-f0-9]{64}$/),
  collectorIncarnation: z.uuid(), assignmentIncarnation: z.uuid(), dockerStartedAt: z.iso.datetime({ offset: true }),
  collectedAtMs: z.number().int().positive(), sequence: z.number().int().positive(), success: z.literal(true),
  cpuNs: z.number().int().nonnegative().optional(),
  values: z.object({ running: z.union([z.literal(0), z.literal(1)]), usage: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().optional(), utilization: z.number().min(0).max(1).optional() }),
}).refine((row) => Date.parse(row.dockerStartedAt) <= row.collectedAtMs);

export class HttpObservationSource implements ObservationSource {
  private inFlight = 0;
  constructor(private readonly token: string, private readonly port = 9470) {
    if (!/^[a-zA-Z0-9_-]{43,128}$/.test(token) || !Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error("Invalid alert collector settings");
    }
  }
  read() { return this.get("/internal/docker-observations", 8, 16_384); }
  async readHistory(runtimeId: string, fromMs: number, toMs: number) {
    if (!z.uuid().safeParse(runtimeId).success || !Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs)) return null;
    const rows = await this.get(`/internal/docker-history/${runtimeId}/${fromMs}/${toMs}`, 120, 98_304);
    if (!rows?.every((row, i) => row.runtimeInstanceId === runtimeId &&
      row.collectedAtMs >= fromMs && row.collectedAtMs <= toMs &&
      (!i || (row.sequence > rows[i - 1]!.sequence && row.collectedAtMs > rows[i - 1]!.collectedAtMs &&
        collectorIdentity(row) === collectorIdentity(rows[i - 1]!))))) return null;
    return rows;
  }
  private async get(path: string, max: number, bytes: number) {
    if (this.inFlight >= 2) return null;
    this.inFlight++;
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}${path}`, {
        headers: { Authorization: `Bearer ${this.token}` }, redirect: "error", signal: AbortSignal.timeout(4000),
      });
      const rows = z.array(collectorRow).max(max).safeParse(await boundedAlertJson(response, bytes));
      return rows.success ? rows.data : null;
    } catch {
      return null;
    } finally {
      this.inFlight--;
    }
  }
}

function collectorIdentity(row: TrustedHistoryRow | TrustedObservation) {
  return [row.runtimeInstanceId, row.attempt, row.containerId, row.assignmentIncarnation,
    row.collectorIncarnation, row.dockerStartedAt].join("/");
}
export interface RuntimeResolver {
  /** Returns the active runtime row for the scope, or null when not resolvable. */
  resolveRuntime(scope: { workspaceId: string; projectId: string; deploymentId: string }): Promise<{ id: string; attempt: number; containerId: string } | null>;
}

/** DB-backed resolver: the active (highest-attempt) runtime for a deployment scope. */
export class DbRuntimeResolver implements RuntimeResolver {
  constructor(private readonly sql: SqlClient) {}
  async resolveRuntime(scope: { workspaceId: string; projectId: string; deploymentId: string }): Promise<{ id: string; attempt: number; containerId: string } | null> {
    const result = await this.sql.query(
      `SELECT "id", "runtimeAttempt", "containerId"
         FROM "deployment_runtime_instances"
        WHERE "workspaceId" = $1 AND "projectId" = $2 AND "deploymentId" = $3
        ORDER BY "runtimeAttempt" DESC
        LIMIT 1`,
      [scope.workspaceId, scope.projectId, scope.deploymentId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const id = row["id"];
    if (typeof id !== "string") return null;
    return { id, attempt: Number(row["runtimeAttempt"]), containerId: row["containerId"] == null ? "" : String(row["containerId"]) };
  }
}

/** Resolve the target runtime from the collect scope; null when scope is incomplete. */
async function resolveScopedRuntime(input: CollectInput, resolver: RuntimeResolver): Promise<{ id: string; attempt: number; containerId: string } | null> {
  const scope = input.scope;
  if (!scope || !scope.workspaceId || !scope.projectId || !scope.deploymentId) return null;
  return resolver.resolveRuntime({ workspaceId: scope.workspaceId, projectId: scope.projectId, deploymentId: scope.deploymentId });
}

/** Memory utilization ratio from a trusted observation, or null. */
export function memoryRatioFromObservation(obs: TrustedObservation): number | null {
  if (obs.values.running !== 1) return null;
  if (typeof obs.values.utilization === "number" && Number.isFinite(obs.values.utilization)) return obs.values.utilization;
  if (typeof obs.values.usage === "number" && typeof obs.values.limit === "number" && obs.values.limit > 0) return obs.values.usage / obs.values.limit;
  return null;
}

/** Per-sample CPU percentage from trusted history (delta cpuNs / elapsed). */
export function cpuPercentagesFromHistory(rows: readonly TrustedHistoryRow[]): MetricObservation[] {
  const sorted = [...rows].sort((a, b) => a.collectedAtMs - b.collectedAtMs);
  const out: MetricObservation[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    if (prev.cpuNs === undefined || cur.cpuNs === undefined || cur.cpuNs < prev.cpuNs) { out.push({ timestampMs: cur.collectedAtMs, value: null }); continue; }
    const elapsed = cur.collectedAtMs - prev.collectedAtMs;
    if (elapsed <= 0) { out.push({ timestampMs: cur.collectedAtMs, value: null }); continue; }
    out.push({ timestampMs: cur.collectedAtMs, value: ((cur.cpuNs - prev.cpuNs) / (elapsed * 1_000_000)) * 100 });
  }
  return out;
}

const MAX_OBSERVATION_AGE_MS = 10_000;

function trustedMatch(obs: TrustedObservation | TrustedHistoryRow,
  runtime: { id: string; attempt: number; containerId: string }, scope: CollectInput["scope"]): boolean {
  return obs.runtimeInstanceId === runtime.id && obs.attempt === runtime.attempt && obs.containerId === runtime.containerId &&
    (!obs.workspaceId || obs.workspaceId === scope?.workspaceId) &&
    (!obs.projectId || obs.projectId === scope?.projectId) &&
    (!obs.deploymentId || obs.deploymentId === scope?.deploymentId);
}

export class MemorySignalCollector implements SignalCollector {
  readonly category = "MEMORY_HIGH" as const;
  constructor(private readonly source: ObservationSource, private readonly resolver: RuntimeResolver, private readonly clock: () => number = Date.now) {}
  async collect(input: CollectInput): Promise<CollectedSignal> {
    const signal = "memory";
    if (input.runtimeInstanceId === null) return unavailableSignal(signal, "no runtime instance");
    const runtime = await resolveScopedRuntime(input, this.resolver);
    if (!runtime) return unavailableSignal(signal, "unresolved runtime");
    if (runtime.id !== input.runtimeInstanceId) return unavailableSignal(signal, "runtime superseded");
    const rows = await this.source.read();
    if (!rows) return unavailableSignal(signal, "no collector data");
    const matching = rows.filter((r) => trustedMatch(r, runtime, input.scope));
    const obs = matching.length === 1 ? matching[0] : undefined;
    if (!obs) return unavailableSignal(signal, "no matching observation");
    if (this.clock() - obs.collectedAtMs > MAX_OBSERVATION_AGE_MS) return unavailableSignal(signal, "stale observation");
    const ratio = memoryRatioFromObservation(obs);
    if (ratio === null) return unavailableSignal(signal, "uncomputable");
    return { signal, observations: [{ timestampMs: obs.collectedAtMs, value: ratio }], identityKey: collectorIdentity(obs), containerId: runtime.containerId, available: true, reason: null };
  }
}

export class CpuHistorySignalCollector implements SignalCollector {
  readonly category = "CPU_HIGH" as const;
  constructor(private readonly source: ObservationSource, private readonly resolver: RuntimeResolver) {}
  async collect(input: CollectInput): Promise<CollectedSignal> {
    const signal = "cpu";
    if (input.runtimeInstanceId === null) return unavailableSignal(signal, "no runtime instance");
    const runtime = await resolveScopedRuntime(input, this.resolver);
    if (!runtime) return unavailableSignal(signal, "unresolved runtime");
    if (runtime.id !== input.runtimeInstanceId) return unavailableSignal(signal, "runtime superseded");
    const rows = await this.source.readHistory(runtime.id, input.nowMs - input.windowMs, input.nowMs);
    if (!rows) return unavailableSignal(signal, "no collector history");
    const trusted = rows.filter((r) => trustedMatch(r, runtime, input.scope));
    if (trusted.length === 0) return unavailableSignal(signal, "no matching history");
    const latest = trusted.at(-1)!;
    if (input.nowMs - latest.collectedAtMs > MAX_OBSERVATION_AGE_MS ||
        trusted.some((row) => collectorIdentity(row) !== collectorIdentity(latest))) {
      return unavailableSignal(signal, "stale or changed collector history");
    }
    return { signal, observations: cpuPercentagesFromHistory(trusted), identityKey: collectorIdentity(latest), containerId: runtime.containerId, available: true, reason: null };
  }
}

/** Deployment registry from a configured collector; empty when unconfigured. */
export function createDeploymentRegistry(source: ObservationSource | null, resolver: RuntimeResolver | null): CollectorRegistry {
  if (!source || !resolver) return createCollectorRegistry([]);
  return createCollectorRegistry([new MemorySignalCollector(source, resolver), new CpuHistorySignalCollector(source, resolver)]);
}

/** Registry backed by the DB runtime resolver; empty when no collector is configured. */
export function createDeploymentRegistryFromDb(source: ObservationSource | null, sql: SqlClient): CollectorRegistry {
  if (!source) return createCollectorRegistry([]);
  return createDeploymentRegistry(source, new DbRuntimeResolver(sql));
}

export type DeploymentCategory = Extract<AlertCategory, "MEMORY_HIGH" | "CPU_HIGH">;

type HealthSignal = Extract<AlertCategory, "DEPLOYMENT_UNHEALTHY" | "CONTAINER_STOPPED" | "RECOVERY_FAILED">;

export class RuntimeHealthSignalCollector implements SignalCollector {
  constructor(readonly category: HealthSignal, private readonly sql: SqlClient) {}

  async collect(input: CollectInput): Promise<CollectedSignal> {
    const signal = this.category.toLowerCase();
    const scope = input.scope;
    if (!scope?.workspaceId || !scope.projectId || !scope.deploymentId || !input.runtimeInstanceId) {
      return unavailableSignal(signal, "missing runtime scope");
    }
    const result = await this.sql.query(
      `SELECT h."generation", h."status", h."lastCheckedAt" AT TIME ZONE 'UTC' AS "lastCheckedAt", c."dockerState", c."dockerResult",
              a."status" AS "recoveryStatus", a."finishedAt" AT TIME ZONE 'UTC' AS "finishedAt"
         FROM (
           SELECT "id" FROM "deployment_runtime_instances"
            WHERE "workspaceId" = $1 AND "projectId" = $2 AND "deploymentId" = $3
            ORDER BY "runtimeAttempt" DESC LIMIT 1
         ) r
         JOIN LATERAL (
           SELECT * FROM "deployment_health_states" WHERE "runtimeInstanceId" = r.id
             AND "workspaceId" = $1 AND "projectId" = $2 AND "deploymentId" = $3
            ORDER BY "generation" DESC LIMIT 1
         ) h ON true
         LEFT JOIN LATERAL (
           SELECT "dockerResult", "dockerState" FROM "deployment_health_checks"
            WHERE "runtimeInstanceId" = r.id AND "workspaceId" = $1 AND "projectId" = $2 AND "deploymentId" = $3
              AND "generation" = h."generation" AND "checkedAt" = h."lastCheckedAt"
            ORDER BY "id" DESC LIMIT 1
         ) c ON true
         LEFT JOIN LATERAL (
           SELECT "status", "finishedAt" FROM "deployment_recovery_attempts"
            WHERE "runtimeInstanceId" = r.id AND "workspaceId" = $1 AND "projectId" = $2 AND "deploymentId" = $3
              AND "status" IN ('SUCCEEDED', 'FAILED')
              AND "finishedAt" IS NOT NULL
            ORDER BY "finishedAt" DESC, "id" DESC LIMIT 1
         ) a ON true
        WHERE r.id = $4`,
      [scope.workspaceId, scope.projectId, scope.deploymentId, input.runtimeInstanceId],
    );
    const row = result.rows[0];
    if (!row) return unavailableSignal(signal, "no current health state");
    const timestamp = this.category === "RECOVERY_FAILED" ? row["finishedAt"] : row["lastCheckedAt"];
    let value: number | null = null;
    if (this.category === "RECOVERY_FAILED") {
      if (row["recoveryStatus"] === "FAILED") value = 1;
      if (row["recoveryStatus"] === "SUCCEEDED") value = 0;
    } else if (this.category === "DEPLOYMENT_UNHEALTHY") {
      if (row["status"] === "HEALTHY") value = 0;
      if (row["status"] === "UNHEALTHY") value = 1;
    } else {
      if (row["dockerResult"] === "PASSED" && row["dockerState"] === "running") value = 0;
      if (row["dockerResult"] === "FAILED" && ["exited", "dead"].includes(String(row["dockerState"]))) value = 1;
    }
    if (!(timestamp instanceof Date) || value === null) return unavailableSignal(signal, "no definitive result");
    return { signal, observations: [{ timestampMs: timestamp.getTime(), value }], available: true, reason: null,
      identityKey: `${input.runtimeInstanceId}/${String(row["generation"])}`, healthGeneration: Number(row["generation"]) };
  }
}
