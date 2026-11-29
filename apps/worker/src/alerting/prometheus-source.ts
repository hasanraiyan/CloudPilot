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
export interface PrometheusSource { query(expr: string, nowMs?: number): Promise<PrometheusRead | null> }

export async function boundedAlertJson(response: Response, limit: number): Promise<unknown> {
  if (!response.ok || Number(response.headers.get("content-length")) > limit || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) return JSON.parse(text + decoder.decode());
      size += result.value.byteLength;
      if (size > limit) return null;
      text += decoder.decode(result.value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export class HttpPrometheusSource implements PrometheusSource {
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5_000) {}
  async query(expr: string, nowMs = Date.now()): Promise<PrometheusRead | null> {
    const base = this.baseUrl.replace(/\/+$/, "");
    const url = `${base}/api/v1/query?query=${encodeURIComponent(expr)}&time=${nowMs / 1_000}`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(this.timeoutMs), redirect: "error" });
      const body = await boundedAlertJson(response, 65_536) as {
        status?: string;
        data?: { result?: Array<{ value?: [number, string] }> };
      } | null;
      if (body?.status !== "success" || body.data?.result?.length !== 1) return null;
      const pair = body.data?.result?.[0]?.value;
      if (!pair || !Number.isFinite(pair[0]) || typeof pair[1] !== "string" || !pair[1].trim()) return null;
      const value = Number(pair[1]);
      if (!Number.isFinite(value)) return null;
      const timestampMs = Math.round(pair[0] * 1_000);
      return timestampMs > 0 && timestampMs <= nowMs ? { value, timestampMs } : null;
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
    private readonly timestampExpr?: string,
  ) {}
  async collect(input: CollectInput): Promise<CollectedSignal> {
    if (input.runtimeInstanceId !== null || (input.scope && Object.values(input.scope).some((part) => part !== null))) {
      return unavailableSignal(this.signal, "platform-scoped signal");
    }
    const [read, measured] = await Promise.all([
      this.source.query(this.expr, input.nowMs),
      this.timestampExpr ? this.source.query(this.timestampExpr, input.nowMs) : null,
    ]);
    if (read === null) return unavailableSignal(this.signal, "no prometheus data");
    const value = this.extract(read);
    const timestampMs = this.timestampExpr && measured ? Math.round(measured.value * 1_000) : read.timestampMs;
    if (value === null || (this.timestampExpr && !measured) || !Number.isFinite(timestampMs) ||
        timestampMs <= 0 || timestampMs > input.nowMs) return unavailableSignal(this.signal, "uncomputable");
    return {
      signal: this.signal,
      observations: [{ timestampMs, value }],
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
      "max(timestamp(cloudpilot_infra_last_success_timestamp_seconds) - cloudpilot_infra_last_success_timestamp_seconds)",
      (read) => (read.value >= 0 ? read.value : null),
      "min(timestamp(cloudpilot_infra_last_success_timestamp_seconds))",
    ),
    new PrometheusSignalCollector(
      "WORKER_UNAVAILABLE", "worker_available", source,
      "min(cloudpilot_worker_available)",
      (read) => asCount(read.value),
      "min(timestamp(cloudpilot_worker_available))",
    ),
    new PrometheusSignalCollector(
      "POSTGRESQL_UNAVAILABLE", "postgres_up", source,
      'cloudpilot_infra_backend_up{job="cloudpilot-postgres"}',
      (read) => asCount(read.value),
      'timestamp(cloudpilot_infra_backend_up{job="cloudpilot-postgres"})',
    ),
    new PrometheusSignalCollector(
      "REDIS_UNAVAILABLE", "redis_up", source,
      'cloudpilot_infra_backend_up{job="cloudpilot-redis"}',
      (read) => asCount(read.value),
      'timestamp(cloudpilot_infra_backend_up{job="cloudpilot-redis"})',
    ),
  ]);
}
