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

/** Minimal trusted observation (subset of the collector contract). */
export interface TrustedObservation {
  runtimeInstanceId: string;
  attempt: number;
  containerId: string;
  collectedAtMs: number;
  values: { running: 0 | 1; usage?: number; limit?: number; utilization?: number };
}
export interface TrustedHistoryRow {
  runtimeInstanceId: string;
  attempt: number;
  containerId: string;
  collectedAtMs: number;
  cpuNs?: number;
  values: { running: 0 | 1 };
}

export interface ObservationSource {
  read(): Promise<readonly TrustedObservation[] | null>;
  readHistory(runtimeId: string, fromMs: number, toMs: number): Promise<readonly TrustedHistoryRow[] | null>;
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

function trustedMatch(obs: { runtimeInstanceId: string; attempt: number; containerId: string }, runtime: { id: string; attempt: number; containerId: string }): boolean {
  return obs.runtimeInstanceId === runtime.id && obs.attempt === runtime.attempt && obs.containerId === runtime.containerId;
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
    const obs = rows.find((r) => trustedMatch(r, runtime));
    if (!obs) return unavailableSignal(signal, "no matching observation");
    if (this.clock() - obs.collectedAtMs > MAX_OBSERVATION_AGE_MS) return unavailableSignal(signal, "stale observation");
    const ratio = memoryRatioFromObservation(obs);
    if (ratio === null) return unavailableSignal(signal, "uncomputable");
    return { signal, observations: [{ timestampMs: obs.collectedAtMs, value: ratio }], identityKey: runtime.id, available: true, reason: null };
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
    const trusted = rows.filter((r) => trustedMatch(r, runtime));
    if (trusted.length === 0) return unavailableSignal(signal, "no matching history");
    return { signal, observations: cpuPercentagesFromHistory(trusted), identityKey: runtime.id, available: true, reason: null };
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