/**
 * CloudPilot — Prometheus-backed platform signal collectors (Phase 5.9.7.B.1)
 *
 * These collectors RETRIEVE trusted monitoring data from the local Prometheus
 * (allowlisted platform PromQL only) rather than transforming supplied values.
 * Any failure (unreachable, non-success, non-finite) yields an unavailable
 * signal with zero observations — never a fabricated zero.
 *
 * Deployment-scoped CPU/memory are intentionally NOT registered: container
 * metrics are labelled only by reusable `slot` (no container/epoch identity,
 * see 5.9.5.B), so per-deployment attribution is not yet trustworthy. Those
 * targets resolve to "no collector" and stay INSUFFICIENT_DATA.
 */

import type { AlertCategory } from "@cloudpilot/alerting";
import {
  unavailableSignal, type CollectInput, type CollectedSignal, type SignalCollector, type CollectorRegistry, createCollectorRegistry,
} from "./adapters.js";

export interface PrometheusRead { value: number; timestampMs: number }
export interface PrometheusSource { query(expr: string): Promise<PrometheusRead | null> }

export class HttpPrometheusSource implements PrometheusSource {
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5_000) {}
  async query(expr: string): Promise<PrometheusRead | null> {
    const base = this.baseUrl.replace(/\/+$/, "");
    const url = `${base}/api/v1/query?query=${encodeURIComponent(expr)}`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(this.timeoutMs) });
      if (!response.ok) return null;
      const body = (await response.json()) as {
        status?: string;
        data?: { result?: Array<{ value?: [number, string] }> };
      };
      if (body.status !== "success") return null;
      const pair = body.data?.result?.[0]?.value;
      if (!pair) return null;
      const value = Number(pair[1]);
      if (!Number.isFinite(value)) return null;
      return { value, timestampMs: pair[0] * 1_000 };
    } catch {
      return null;
    }
  }
}

export class PrometheusSignalCollector implements SignalCollector {
  constructor(
    readonly category: AlertCategory,
    private readonly signal: string,
    private readonly source: PrometheusSource,
    private readonly expr: string,
    private readonly extract: (read: PrometheusRead) => number | null,
  ) {}
  async collect(input: CollectInput): Promise<CollectedSignal> {
    if (input.runtimeInstanceId !== null) return unavailableSignal(this.signal, "platform-scoped signal");
    const read = await this.source.query(this.expr);
    if (read === null) return unavailableSignal(this.signal, "no prometheus data");
    const value = this.extract(read);
    if (value === null) return unavailableSignal(this.signal, "uncomputable");
    return {
      signal: this.signal,
      observations: [{ timestampMs: read.timestampMs, value }],
      identityKey: null,
      available: true,
      reason: null,
    };
  }
}

const asCount = (down: number) => (down < 1 ? 1 : 0);

/** Platform collectors over trusted allowlisted PromQL. */
export function createPlatformRegistry(source: PrometheusSource): CollectorRegistry {
  return createCollectorRegistry([
    new PrometheusSignalCollector(
      "MONITORING_DATA_STALE", "monitoring_freshness", source,
      "max(time() - cloudpilot_infra_last_success_timestamp_seconds)",
      (read) => (read.value >= 0 ? read.value : null),
    ),
    new PrometheusSignalCollector(
      "WORKER_UNAVAILABLE", "worker_available", source,
      "min(cloudpilot_worker_available)",
      (read) => asCount(read.value),
    ),
    new PrometheusSignalCollector(
      "POSTGRESQL_UNAVAILABLE", "postgres_up", source,
      'cloudpilot_infra_backend_up{job="cloudpilot-postgres"}',
      (read) => asCount(read.value),
    ),
    new PrometheusSignalCollector(
      "REDIS_UNAVAILABLE", "redis_up", source,
      'cloudpilot_infra_backend_up{job="cloudpilot-redis"}',
      (read) => asCount(read.value),
    ),
  ]);
}