/**
 * CloudPilot — Monitoring query contracts (Phase 5.9.5.A)
 *
 * Typed internal result contracts. These are backend-only; no public route
 * exposes them in this phase. Missing data is never converted to zero and
 * missing samples are never interpolated.
 */

export type QueryScope = "platform" | "deployment";

/** Internal unit convention. Ratios are 0..1 and converted to percentages once at presentation. */
export type MetricUnit =
  | "ratio"
  | "percentage"
  | "bytes"
  | "seconds"
  | "milliseconds"
  | "count"
  | "connections"
  | "timestamp_seconds"
  | "bytes_per_second"
  | "operations_per_second"
  | "requests_per_second";

export type QueryStatus =
  | "ok"
  | "empty"
  | "stale"
  | "unsupported"
  | "disabled"
  | "unavailable"
  | "timeout"
  | "invalid_upstream"
  | "invalid_request"
  | "busy";

export type SeriesPoint = Readonly<{
  /** Unix epoch milliseconds, exactly as observed upstream. */
  timestampMs: number;
  /** null represents an unavailable or non-finite upstream value (NaN/Infinity). */
  value: number | null;
}>;

export type MetricSeries = Readonly<{
  labels: Readonly<Record<string, string>>;
  points: readonly SeriesPoint[];
}>;

export type QueryResult = Readonly<{
  id: string;
  scope: QueryScope;
  unit: MetricUnit;
  status: QueryStatus;
  series: readonly MetricSeries[];
  /** Seconds since the freshest sample, when the catalog declares a freshness metric. */
  staleSeconds?: number;
  /** Non-sensitive, normalized message; never contains upstream bodies or credentials. */
  message?: string;
}>;

export type CatalogFilters = Readonly<{
  route?: string;
  queue?: string;
  state?: string;
  jobType?: string;
  outcome?: string;
  reason?: string;
  trigger?: string;
  slot?: number;
  backend?: string;
}>;

export type InstantQueryRequest = Readonly<{
  id: string;
  timeMs?: number;
  filters?: CatalogFilters;
  signal?: AbortSignal;
}>;

export type RangeQueryRequest = Readonly<{
  id: string;
  startMs: number;
  endMs: number;
  stepSeconds: number;
  filters?: CatalogFilters;
  signal?: AbortSignal;
}>;

export type QueryRequest = InstantQueryRequest | RangeQueryRequest;

export function isRangeRequest(request: QueryRequest): request is RangeQueryRequest {
  return (request as RangeQueryRequest).startMs !== undefined;
}