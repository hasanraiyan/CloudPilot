/** Internal deployment queries backed by atomic collector observations. */

import { getCatalogEntry } from "./catalog.js";
import type { MonitoringConfig } from "./config.js";
import { isRangeRequest, type MetricUnit, type MetricSeries, type SeriesPoint, type RangeQueryRequest, type QueryRequest, type QueryResult } from "./contracts.js";
import type { MonitoringAuthorizationService } from "./authorization.js";
import type { CollectorObservationClient, DockerObservation, HistoricalDockerObservation } from "./collector-observations.js";
import type { RuntimeMetricIdentityResolver, RuntimeRow } from "./runtime-identity.js";
import { containerNamesEqual } from "./container-name.js";
import type {
  AuthorizationDenialCode,
  AuthorizedMonitoringScope,
  IdentityFailureCode,
  MetricAvailability,
  MonitoringScopeRequest,
} from "./identity-contracts.js";

export type DeploymentMetricResult =
  | { readonly kind: "denied"; readonly code: AuthorizationDenialCode }
  | { readonly kind: "identity"; readonly availability: MetricAvailability; readonly code: IdentityFailureCode }
  | { readonly kind: "restricted"; readonly availability: "platform_restricted" }
  | { readonly kind: "historical"; readonly availability: "unsupported_historical" }
  | { readonly kind: "result"; readonly availability: MetricAvailability; readonly result: QueryResult };

const identityAvailability = (code: IdentityFailureCode): MetricAvailability => {
  switch (code) {
    case "missing_runtime":
    case "runtime_not_active":
    case "runtime_superseded":
      return "missing_runtime";
    case "identity_mismatch":
    case "slot_unbound":
      return "identity_mismatch";
    default:
      return "unavailable";
  }
};

export const CPU_HISTORY_METRIC = "infra.container_cpu_ratio";

const gauges = new Map<string, [keyof DockerObservation["values"], MetricUnit]>([
  ["infra.container_running", ["running", "count"]],
  ["infra.container_memory_bytes", ["usage", "bytes"]],
  ["infra.container_memory_limit_bytes", ["limit", "bytes"]],
  ["infra.container_memory_utilization_ratio", ["utilization", "ratio"]],
]);

export function deploymentMonitoringMetrics() {
  const current = Array.from(gauges, ([id, [, unit]]) => ({ id, unit }));
  return { current, history: [...current, { id: CPU_HISTORY_METRIC, unit: "percentage" as const }] };
}

const unavailable = { kind: "identity", availability: "unavailable", code: "unavailable" } as const;
const stale = { kind: "identity", availability: "stale_identity", code: "unavailable" } as const;
export const MAX_OBSERVATION_AGE_MS = 10_000;

function matchesRuntime(observation: DockerObservation, runtime: RuntimeRow): boolean {
  return observation.workspaceId === runtime.workspaceId && observation.projectId === runtime.projectId &&
    observation.deploymentId === runtime.deploymentId && observation.runtimeInstanceId === runtime.id &&
    observation.attempt === runtime.runtimeAttempt && observation.containerId === runtime.containerId &&
    containerNamesEqual(observation.containerName, runtime.containerName);
}

function sameAssignment(before: DockerObservation, after: DockerObservation): boolean {
  return before.slot === after.slot && before.collectorIncarnation === after.collectorIncarnation &&
    before.assignmentIncarnation === after.assignmentIncarnation && before.dockerStartedAt === after.dockerStartedAt &&
    after.sequence > before.sequence && after.collectedAtMs > before.collectedAtMs;
}

export class DeploymentMetricsService {
  constructor(
    private readonly auth: MonitoringAuthorizationService,
    private readonly resolver: RuntimeMetricIdentityResolver,
    private readonly collector: CollectorObservationClient | null,
    private readonly config: Pick<MonitoringConfig, "enabled"> & { historicalEnabled?: boolean },
    private readonly clock = Date.now,
  ) {}

  async query(
    userId: string | undefined | null,
    scopeRequest: MonitoringScopeRequest,
    query: QueryRequest,
  ): Promise<DeploymentMetricResult> {
    const request = { ...scopeRequest };
    const authorization = await this.auth.authorize(userId, request);
    if (!authorization.authorized) return { kind: "denied", code: authorization.code };

    const entry = getCatalogEntry(query.id);
    if (entry && entry.scope !== "deployment") {
      return { kind: "restricted", availability: "platform_restricted" };
    }
    if (isRangeRequest(query) && this.config.enabled && this.config.historicalEnabled && this.collector) {
      return this.queryHistory(authorization.scope, request, { ...query }, this.collector);
    }
    if (isRangeRequest(query) || query.timeMs !== undefined) {
      return { kind: "historical", availability: "unsupported_historical" };
    }
    const gauge = gauges.get(query.id);
    if (!gauge || !this.config.enabled || !this.collector) return unavailable;
    const [field, unit] = gauge;
    const resultId = query.id;
    const signal = query.signal;

    const initial = await this.resolver.resolveRuntime(authorization.scope);
    if (!initial.ok) return { kind: "identity", availability: identityAvailability(initial.code), code: initial.code };

    const readCurrent = async () => (await this.collector?.read(signal))?.find((row) => matchesRuntime(row, initial.runtime));
    const before = await readCurrent();
    if (!before) return unavailable;

    const revalidate = async (observation: DockerObservation) => {
      const access = await this.auth.authorize(userId, request);
      if (!access.authorized) return { kind: "denied", code: access.code } as const;
      const runtime = await this.resolver.resolveRuntime(access.scope);
      if (!runtime.ok || !matchesRuntime(observation, runtime.runtime) || signal?.aborted) return unavailable;
      return null;
    };
    const firstDenial = await revalidate(before);
    if (firstDenial) return firstDenial;
    if (!this.fresh(before)) return before.collectedAtMs <= this.clock() ? stale : unavailable;
    const current = await readCurrent();
    if (!current || !sameAssignment(before, current)) return unavailable;

    const finalDenial = await revalidate(current);
    if (finalDenial) return finalDenial;
    if (current.collectedAtMs > this.clock()) return unavailable;
    if (!this.fresh(before) || !this.fresh(current)) return stale;
    const value = current.values[field];
    const series = value === undefined ? [] : [{ labels: {}, points: [{ timestampMs: current.collectedAtMs, value }] }];
    return {
      kind: "result", availability: "available",
      result: { id: resultId, scope: "deployment", unit, status: series.length ? "ok" : "empty", series },
    };
  }

  private async queryHistory(
    scope: AuthorizedMonitoringScope,
    request: MonitoringScopeRequest,
    query: RangeQueryRequest,
    collector: CollectorObservationClient,
  ): Promise<DeploymentMetricResult> {
    const { startMs, endMs, stepSeconds, signal, id } = query;
    const cpu = id === CPU_HISTORY_METRIC;
    const gauge = gauges.get(id);
    if ((!cpu && !gauge) || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) ||
        startMs <= 0 || endMs < startMs || endMs > this.clock() || endMs - startMs > 1_200_000 ||
        stepSeconds !== 10) {
      return { kind: "historical", availability: "unsupported_historical" };
    }

    const { runtimeInstanceId, ...latestScope } = scope;
    const initial = await this.resolver.resolveRuntime(latestScope);
    if (!initial.ok) return { kind: "identity", availability: identityAvailability(initial.code), code: initial.code };
    if (runtimeInstanceId !== undefined && runtimeInstanceId !== initial.runtime.id) return unavailable;
    const rows = await collector.readHistory(initial.runtime.id, startMs, endMs, signal);
    const access = await this.auth.authorize(scope.userId, request);
    if (!access.authorized) return { kind: "denied", code: access.code };
    const { runtimeInstanceId: _requestedRuntime, ...latestAccessScope } = access.scope;
    const current = await this.resolver.resolveRuntime(latestAccessScope);
    if (!current.ok) return { kind: "identity", availability: identityAvailability(current.code), code: current.code };
    if (!rows || signal?.aborted) return unavailable;
    const before = initial.runtime;
    const after = current.runtime;
    if (before.id !== after.id || before.runtimeAttempt !== after.runtimeAttempt ||
        before.containerId !== after.containerId || !containerNamesEqual(before.containerName, after.containerName) ||
        rows.some((row) => !matchesRuntime(row, before) || !matchesRuntime(row, after) ||
          row.collectedAtMs < startMs || row.collectedAtMs > endMs)) return unavailable;

    const series: MetricSeries[] = [];
    let previous: HistoricalDockerObservation | undefined;
    let points: SeriesPoint[] = [];
    const flush = () => {
      if (points.length) series.push({ labels: {}, points });
      points = [];
    };
    const field = gauge?.[0];
    const unit = cpu ? "percentage" : gauge?.[1];
    if (unit === undefined) return unavailable;
    for (const row of rows) {
      const elapsed = previous ? row.collectedAtMs - previous.collectedAtMs : 0;
      const contiguous = previous !== undefined && sameAssignment(previous, row) &&
        row.sequence === previous.sequence + 1 && elapsed <= 15_000;
      if (!contiguous) flush();

      let value: number | null = field ? row.values[field] ?? null : null;
      if (cpu && contiguous && previous?.cpuNs !== undefined && row.cpuNs !== undefined &&
          row.cpuNs >= previous.cpuNs) {
        value = ((row.cpuNs - previous.cpuNs) / (elapsed * 1_000_000)) * 100;
      }
      points.push({ timestampMs: row.collectedAtMs, value });
      previous = row;
    }
    flush();
    // One series per uninterrupted segment. Null points mark unavailable values or deltas.
    return {
      kind: "result", availability: "available",
      result: { id, scope: "deployment", unit, status: series.length ? "ok" : "empty", series },
    };
  }

  private fresh(observation: DockerObservation): boolean {
    const age = this.clock() - observation.collectedAtMs;
    return age >= 0 && age <= MAX_OBSERVATION_AGE_MS;
  }
}
