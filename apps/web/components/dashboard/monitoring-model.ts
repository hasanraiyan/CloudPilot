export type Metric = { id: string; label: string; unit: string };
const metric = (id: string, label: string, unit: string): Metric => ({ id, label, unit });

export const PLATFORM_GROUPS = [
  { id: "overview", label: "Overview", metrics: [
    metric("platform.targets_up", "Prometheus targets", "count"),
    metric("platform.infra_backend_up", "Infrastructure collectors", "count"),
    metric("platform.worker_available", "Worker availability", "count"),
    metric("platform.health_monitoring_enabled", "Health monitoring capability", "count"),
    metric("platform.automatic_recovery_enabled", "Automatic recovery capability", "count"),
    metric("platform.infra_freshness_seconds", "Infrastructure collection age", "seconds"),
  ] },
  { id: "api", label: "API Performance", metrics: [
    metric("app.request_rate", "HTTP request rate", "requests_per_second"),
    metric("app.error_rate", "HTTP 5xx ratio", "ratio"),
    metric("app.latency_p50", "P50 request latency", "milliseconds"),
    metric("app.latency_p95", "P95 request latency", "milliseconds"),
    metric("app.latency_p99", "P99 request latency", "milliseconds"),
    metric("app.in_flight", "Requests in flight", "count"),
  ] },
  { id: "workers", label: "Workers", metrics: [
    metric("platform.worker_available", "Worker availability", "count"),
    metric("worker.jobs_total", "Job processing observations", "count"),
    metric("worker.in_flight", "Jobs in flight", "count"),
    metric("worker.stalls", "Stalled jobs", "count"),
    metric("worker.job_duration_p95", "P95 job duration", "seconds"),
  ] },
  { id: "queues", label: "Queues", metrics: [
    metric("queue.jobs", "Queue jobs by state", "count"),
    metric("queue.collection_success", "Collection success", "count"),
    metric("queue.freshness_seconds", "Collection age", "seconds"),
  ] },
  { id: "postgresql", label: "PostgreSQL", metrics: [
    metric("infra.postgres_connections", "Database connections", "connections"),
    metric("infra.postgres_database_size_bytes", "Database size", "bytes"),
    metric("infra.postgres_cache_hit_ratio", "Cache hit ratio", "ratio"),
    metric("infra.postgres_transaction_rate", "Transaction rate", "operations_per_second"),
    metric("platform.infra_backend_up", "Collection success", "count"),
    metric("platform.infra_freshness_seconds", "Collection age", "seconds"),
  ] },
  { id: "redis", label: "Redis", metrics: [
    metric("infra.redis_memory_bytes", "Memory usage", "bytes"),
    metric("infra.redis_connected_clients", "Connected clients", "connections"),
    metric("infra.redis_command_rate", "Command rate", "operations_per_second"),
    metric("infra.redis_cache_hit_ratio", "Cache hit ratio", "ratio"),
    metric("platform.infra_backend_up", "Collection success", "count"),
    metric("platform.infra_freshness_seconds", "Collection age", "seconds"),
  ] },
  { id: "health-recovery", label: "Health & Recovery", metrics: [
    metric("health.checks_total", "Health check observations", "count"),
    metric("health.check_duration_p95", "P95 health check duration", "seconds"),
    metric("health.batch_total", "Monitoring batch observations", "count"),
    metric("recovery.attempts_total", "Recovery attempt observations", "count"),
    metric("recovery.duration_p95", "P95 recovery duration", "seconds"),
  ] },
] as const;

export type PlatformGroup = typeof PLATFORM_GROUPS[number]["id"];

export const DEPLOYMENT_CURRENT = [
  metric("infra.container_running", "Container running state", "count"),
  metric("infra.container_memory_bytes", "Memory usage", "bytes"),
  metric("infra.container_memory_limit_bytes", "Configured memory limit", "bytes"),
  metric("infra.container_memory_utilization_ratio", "Memory utilization", "ratio"),
];
export const DEPLOYMENT_HISTORY = [
  ...DEPLOYMENT_CURRENT, metric("infra.container_cpu_ratio", "CPU utilization", "percentage"),
];

export type Status = "available" | "empty" | "stale" | "unavailable" | "disabled" | "busy" | "timeout" |
  "unsupported" | "missing_workspace" | "missing_runtime" | "forbidden" | "inaccessible" | "unauthenticated" | "invalid" | "unknown";
export type Point = { timestampMs: number; value: number | null };
export type PlatformMetric = {
  id: string;
  unit: string | null;
  availability: Status;
  evaluationTimeMs: number;
  freshness: { maxCollectionAgeSeconds: number; collectionAgeSeconds: number | null } | null;
  series: { labels: Record<string, string>; points: { evaluationTimestampMs: number; value: number | null }[] }[];
};
export type DeploymentOverview = {
  availability: Status;
  latestObservationMs: number | null;
  freshnessMs: number;
  metrics: { current: { id: string; unit: string }[]; history: { id: string; unit: string }[] };
  history: { enabled: boolean; maxRangeMs: number; cadenceSeconds: number; maxRecords: number; durable: false };
};
export type DeploymentMetric = {
  status: "available" | "empty";
  metric: string;
  unit: string;
  segments: { points: Point[] }[];
};

export const platformPollMs = 15_000;
export const deploymentPollMs = 10_000;
export const maxDeploymentRangeMs = 20 * 60_000;
export const maxPlatformRangeMs = 7 * 24 * 60 * 60_000;

export function platformStepSeconds(rangeMs: number) {
  // Reserve ten points for each of the 100 series allowed by the API.
  return Math.max(15, Math.ceil(rangeMs / 1000 / 9));
}

export function isMonitoringTerminal(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const { status, code } = error as { status?: number; code?: string };
  return status === 401 || status === 403 || code === "MONITORING_DISABLED";
}

export function pollingInterval(error: unknown, base: number) {
  if (isMonitoringTerminal(error)) return false;
  if (!error) return base;
  const { status, code } = error as { status?: number; code?: string };
  if (status === 400 || status === 404 || code?.startsWith("UNSUPPORTED")) return false;
  return 60_000;
}

export function monitoringKey(scope: readonly [string, string], ...selection: (string | number)[]) {
  return ["monitoring", ...scope, ...selection] as const;
}

const messages: Record<Status, { title: string; description: string }> = {
  available: { title: "Available", description: "Measurements are available for this selection." },
  empty: { title: "No observations", description: "No measurements are available for this selection." },
  stale: { title: "Stale observations", description: "The latest verified observations are too old to display as current." },
  unavailable: { title: "Monitoring unavailable", description: "Monitoring could not retrieve verified measurements." },
  disabled: { title: "Monitoring disabled", description: "Monitoring is disabled for this source." },
  busy: { title: "Monitoring busy", description: "The monitoring service is handling other requests. Try again shortly." },
  timeout: { title: "Request timed out", description: "The monitoring source did not respond in time." },
  unsupported: { title: "Metric unsupported", description: "This measurement is not available through monitoring." },
  missing_workspace: { title: "Select a workspace", description: "Choose an active workspace to view deployment resources." },
  missing_runtime: { title: "No active runtime", description: "This deployment has no verified active runtime." },
  forbidden: { title: "Platform access restricted", description: "Platform metrics require an explicit operator grant. Authorized deployment metrics are available separately." },
  inaccessible: { title: "Deployment unavailable", description: "This deployment could not be accessed in the active workspace." },
  unauthenticated: { title: "Session expired", description: "Sign in again to continue." },
  invalid: { title: "Invalid selection", description: "Check the selected metric and time range." },
  unknown: { title: "Status unknown", description: "There are no verified measurements for this state." },
};

export function monitoringMessage(source: unknown) {
  if (typeof source === "string" && Object.hasOwn(messages, source)) return messages[source as Status];
  if (!source || typeof source !== "object") return messages.unknown;
  const { status, code } = source as { status?: number; code?: string };
  if (status === 401) return messages.unauthenticated;
  if (status === 403) return messages.forbidden;
  if (code === "MONITORING_RUNTIME_MISSING") return messages.missing_runtime;
  if (status === 404) return messages.inaccessible;
  if (code === "MONITORING_DISABLED") return messages.disabled;
  if (code === "MONITORING_STALE") return messages.stale;
  if (code?.startsWith("UNSUPPORTED")) return messages.unsupported;
  if (code === "MONITORING_BUSY" || status === 429) return messages.busy;
  if (code === "MONITORING_TIMEOUT" || status === 504) return messages.timeout;
  if (status === 400) return messages.invalid;
  return messages.unavailable;
}

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const smallNumber = new Intl.NumberFormat("en", { maximumSignificantDigits: 3 });
const tinyNumber = new Intl.NumberFormat("en", { notation: "scientific", maximumSignificantDigits: 3 });

function formatNumber(value: number) {
  const magnitude = Math.abs(value);
  if (magnitude > 0 && magnitude < 0.0001) return tinyNumber.format(value);
  if (magnitude > 0 && magnitude < 0.01) return smallNumber.format(value);
  return number.format(value);
}

export function monitoringTooltipTimestamp(row: unknown): number | null {
  if (!row || typeof row !== "object" || !("stamp" in row)) return null;
  return typeof row.stamp === "number" && Number.isFinite(row.stamp) &&
    Math.abs(row.stamp) <= 8.64e15 ? row.stamp : null;
}

export function formatMetric(value: number | null, unit: string) {
  if (value === null || !Number.isFinite(value)) return "—";
  if (unit === "ratio") return `${formatNumber(value * 100)}%`;
  if (unit === "percentage") return `${formatNumber(value)}%`;
  if (unit === "bytes") {
    const exponent = value > 0 ? Math.min(4, Math.max(0, Math.floor(Math.log(value) / Math.log(1024)))) : 0;
    return `${formatNumber(value / 1024 ** exponent)} ${["B", "KiB", "MiB", "GiB", "TiB"][exponent]}`;
  }
  const suffix: Record<string, string> = {
    milliseconds: " ms", seconds: " s", requests_per_second: " req/s", operations_per_second: " ops/s",
  };
  return formatNumber(value) + (suffix[unit] ?? "");
}

/** Call separately for every backend identity segment. */
export function chartSegments(points: readonly Point[], cadenceMs: number) {
  const segments: { timestampMs: number; value: number }[][] = [];
  let segment: (typeof segments)[number] = [];
  const flush = () => { if (segment.length) segments.push(segment); segment = []; };
  for (const point of points) {
    const previous = segment.at(-1);
    if (point.value === null || !Number.isFinite(point.value) || !Number.isFinite(point.timestampMs)) {
      flush();
      continue;
    }
    if (previous && (point.timestampMs <= previous.timestampMs || point.timestampMs - previous.timestampMs > cadenceMs * 1.5)) flush();
    segment.push({ timestampMs: point.timestampMs, value: point.value });
  }
  flush();
  return segments;
}
