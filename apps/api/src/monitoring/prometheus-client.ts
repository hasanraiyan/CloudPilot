/**
 * CloudPilot — Prometheus query client (Phase 5.9.5.A)
 *
 * Internal, typed client for the trusted server-configured Prometheus. It never
 * accepts a destination from a request, never follows redirects, bounds time,
 * response size, series and points, limits concurrency (fail-fast), and
 * normalizes all failures into typed statuses without leaking upstream bodies.
 */

import type { MonitoringConfig } from "./config.js";
import type { MetricSeries, QueryRequest, QueryResult, QueryStatus, SeriesPoint } from "./contracts.js";
import { isRangeRequest } from "./contracts.js";
import { validateQuery, type NormalizedQuery } from "./validation.js";

class ResponseTooLarge extends Error {}

function parseValue(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  if (raw === "NaN" || raw === "Infinity" || raw === "-Infinity") return null;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
    throw new ResponseTooLarge("invalid numeric sample");
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function parseSeries(result: unknown[], pointCap: number, range: boolean): MetricSeries[] {
  const series: MetricSeries[] = [];
  let total = 0;
  for (const item of result) {
    if (typeof item !== "object" || item === null) throw new ResponseTooLarge("invalid series");
    const record = item as { metric?: unknown; value?: unknown; values?: unknown };
    if (!record.metric || typeof record.metric !== "object" || Array.isArray(record.metric)) {
      throw new ResponseTooLarge("invalid labels");
    }
    const labels: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(record.metric)) {
      if (typeof value !== "string") throw new ResponseTooLarge("invalid label");
      if (key !== "__name__") labels[key] = value;
    }
    const entries = range ? record.values : [record.value];
    if (!Array.isArray(entries) || entries.length === 0) throw new ResponseTooLarge("invalid series points");
    const points: SeriesPoint[] = [];
    let previous = Number.NEGATIVE_INFINITY;
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "number" ||
          typeof entry[1] !== "string") throw new ResponseTooLarge("invalid sample");
      const timestampMs = entry[0] * 1000;
      if (!Number.isFinite(timestampMs) || timestampMs <= previous) throw new ResponseTooLarge("invalid timestamp");
      previous = timestampMs;
      points.push({ timestampMs, value: parseValue(entry[1]) });
      total += 1;
      if (total > pointCap) throw new ResponseTooLarge("too many points");
    }
    series.push({ labels, points });
  }
  return series;
}

export class PrometheusClient {
  private inFlight = 0;

  constructor(
    private readonly config: MonitoringConfig,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  async query(request: QueryRequest): Promise<QueryResult> {
    const externalSignal = request.signal;
    const base = { id: request.id, scope: "platform" as const, unit: "count" as const, series: [] };
    if (!this.config.enabled) return { ...base, status: "disabled" };

    let normalized: NormalizedQuery;
    try {
      normalized = validateQuery(request, this.config);
    } catch (error) {
      return { ...base, status: "invalid_request", message: error instanceof Error ? error.message : "invalid request" };
    }
    const resultBase = { id: normalized.entry.id, scope: normalized.entry.scope, unit: normalized.entry.unit };

    if (this.inFlight >= this.config.maxConcurrentQueries) return { ...resultBase, status: "busy", series: [] };
    this.inFlight += 1;
    try {
      return isRangeRequest(request)
        ? await this.executeRange(normalized, externalSignal, resultBase)
        : await this.executeInstant(normalized, externalSignal, resultBase);
    } finally {
      this.inFlight -= 1;
    }
  }

  private buildUrl(normalized: NormalizedQuery, range: boolean): string {
    const url = new URL(range ? "/api/v1/query_range" : "/api/v1/query", this.config.baseUrl);
    url.searchParams.set("query", normalized.expr);
    if (range) {
      url.searchParams.set("start", String((normalized.startMs ?? 0) / 1000));
      url.searchParams.set("end", String((normalized.endMs ?? 0) / 1000));
      url.searchParams.set("step", String(normalized.stepSeconds ?? this.config.minStepSeconds));
    } else {
      url.searchParams.set("time", String((normalized.timeMs ?? Date.now()) / 1000));
    }
    return url.toString();
  }

  private async run(url: string, externalSignal: AbortSignal | undefined, range: boolean): Promise<{ status: QueryStatus; series: MetricSeries[]; message?: string }> {
    const timeout = AbortSignal.timeout(this.config.queryTimeoutMs);
    const signal = externalSignal ? AbortSignal.any([externalSignal, timeout]) : timeout;
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: "GET", redirect: "error", headers: { Accept: "application/json" }, signal });
    } catch (error) {
      if (externalSignal?.aborted) throw externalSignal.reason;
      if (signal.aborted) return { status: "timeout", series: [] };
      return { status: "unavailable", series: [], message: "Prometheus unreachable" };
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return { status: "unavailable", series: [], message: `Prometheus HTTP ${response.status}` };
    }
    let text: string;
    try {
      text = await this.readCapped(response);
    } catch (error) {
      if (error instanceof ResponseTooLarge) return { status: "invalid_upstream", series: [], message: "Response too large or malformed" };
      if (externalSignal?.aborted) throw externalSignal.reason;
      if (timeout.aborted) return { status: "timeout", series: [] };
      return { status: "invalid_upstream", series: [], message: "Invalid upstream response" };
    }
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return { status: "invalid_upstream", series: [], message: "Invalid upstream JSON" };
    }
    const record = payload as { status?: unknown; data?: { resultType?: unknown; result?: unknown } };
    if (!record || record.status !== "success" || !record.data || !Array.isArray(record.data.result)) {
      return { status: "invalid_upstream", series: [], message: "Unexpected upstream payload" };
    }
    if (record.data.resultType !== (range ? "matrix" : "vector")) {
      return { status: "invalid_upstream", series: [], message: "Unsupported result type" };
    }
    let series: MetricSeries[];
    try {
      series = parseSeries(record.data.result, this.config.maxPoints, range);
    } catch (error) {
      if (error instanceof ResponseTooLarge) return { status: "invalid_upstream", series: [], message: "Series or points exceed limits" };
      throw error;
    }
    if (series.length > this.config.maxSeries) return { status: "invalid_upstream", series: [], message: "Too many series" };
    return { status: series.length === 0 ? "empty" : "ok", series };
  }

  private async readCapped(response: Response): Promise<string> {
    const reader = response.body?.getReader();
    if (!reader) throw new ResponseTooLarge("missing body");
    const decoder = new TextDecoder();
    let size = 0;
    let output = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > this.config.maxResponseBytes) {
        await reader.cancel();
        throw new ResponseTooLarge("response exceeds cap");
      }
      output += decoder.decode(value, { stream: true });
    }
    output += decoder.decode();
    return output;
  }

  private async executeInstant(normalized: NormalizedQuery, signal: AbortSignal | undefined, base: Pick<QueryResult, "id" | "scope" | "unit">): Promise<QueryResult> {
    const outcome = await this.run(this.buildUrl(normalized, false), signal, false);
    return { ...base, status: outcome.status, series: outcome.series, ...(outcome.message ? { message: outcome.message } : {}) };
  }

  private async executeRange(normalized: NormalizedQuery, signal: AbortSignal | undefined, base: Pick<QueryResult, "id" | "scope" | "unit">): Promise<QueryResult> {
    const outcome = await this.run(this.buildUrl(normalized, true), signal, true);
    return { ...base, status: outcome.status, series: outcome.series, ...(outcome.message ? { message: outcome.message } : {}) };
  }
}