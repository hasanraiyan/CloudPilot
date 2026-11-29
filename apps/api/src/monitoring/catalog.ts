/**
 * CloudPilot — Monitoring query catalog (Phase 5.9.5.A)
 *
 * Internal allowlist of PromQL expressions built from the actual CloudPilot
 * metric families. Callers reference a stable query id; they never supply raw
 * PromQL. Label filters are enumerated/pattern-validated before interpolation.
 *
 * Scope:
 * - "platform"  : global, safe for platform operators.
 * - "deployment": potentially deployment-scoped. Container metrics use bounded
 *   reusable slots and MUST NOT be attributed to a deployment/workspace until
 *   Phase 5.9.5.B implements verified identity mapping.
 */

import type { CatalogFilters, MetricUnit, QueryScope } from "./contracts.js";

export type { CatalogFilters };

export type QueryKind = "instant" | "range";

export type CatalogEntry = Readonly<{
  id: string;
  scope: QueryScope;
  unit: MetricUnit;
  kinds: readonly QueryKind[];
  /** Metric used to derive staleness (seconds since freshest sample). */
  freshnessMetric?: string;
  build: (filters: CatalogFilters, rateWindowSeconds: number) => string;
}>;

const label = (name: string, value: string) => `${name}="${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const match = (name: string, values: readonly string[] | undefined) =>
  values && values.length > 0 ? `${name}=~"${values.join("|")}"` : "";
const eq = (name: string, value: string | number | undefined) =>
  value === undefined ? "" : `${name}="${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const join = (parts: readonly string[]) => parts.filter(Boolean).join(",");
const window = (seconds: number) => `${seconds}s`;

export const queryCatalog: readonly CatalogEntry[] = [
  // ---- Platform availability ----
  {
    id: "platform.targets_up", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: () => "up",
  },
  {
    id: "platform.infra_backend_up", scope: "platform", unit: "count", kinds: ["instant", "range"],
    freshnessMetric: "cloudpilot_infra_last_success_timestamp_seconds",
    build: (f) => join(["cloudpilot_infra_backend_up", eq("backend", f.backend)]),
  },
  {
    id: "platform.infra_freshness_seconds", scope: "platform", unit: "seconds", kinds: ["instant", "range"],
    build: (f) => join(["time() - cloudpilot_infra_last_success_timestamp_seconds", eq("backend", f.backend)]),
  },
  {
    id: "platform.worker_available", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: () => "cloudpilot_worker_available",
  },
  {
    id: "platform.health_monitoring_enabled", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: () => "cloudpilot_worker_health_monitoring_enabled",
  },
  {
    id: "platform.automatic_recovery_enabled", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: () => "cloudpilot_worker_automatic_recovery_enabled",
  },

  // ---- Application performance (job=cloudpilot-api) ----
  {
    id: "app.request_rate", scope: "platform", unit: "requests_per_second", kinds: ["instant", "range"],
    build: (f, w) => `sum by (route) (rate(cloudpilot_http_requests_total{${join([match("route", f.route ? [f.route] : undefined), 'job="cloudpilot-api"'])}}[${window(w)}]))`,
  },
  {
    id: "app.error_rate", scope: "platform", unit: "ratio", kinds: ["instant", "range"],
    build: (f, w) => `(sum (rate(cloudpilot_http_requests_total{${join([match("route", f.route ? [f.route] : undefined), 'status=~"5.."', 'job="cloudpilot-api"'])}}[${window(w)}])) or (0 * (sum (rate(cloudpilot_http_requests_total{${join([match("route", f.route ? [f.route] : undefined), 'job="cloudpilot-api"'])}}[${window(w)}])))))`,
  },
  {
    id: "app.latency_p50", scope: "platform", unit: "milliseconds", kinds: ["instant", "range"],
    build: (f, w) => `1000 * (histogram_quantile(0.5, sum by (le) (rate(cloudpilot_http_request_duration_seconds_bucket{${join([match("route", f.route ? [f.route] : undefined), 'job="cloudpilot-api"'])}}[${window(w)}]))))`,
  },
  {
    id: "app.latency_p95", scope: "platform", unit: "milliseconds", kinds: ["instant", "range"],
    build: (f, w) => `1000 * (histogram_quantile(0.95, sum by (le) (rate(cloudpilot_http_request_duration_seconds_bucket{${join([match("route", f.route ? [f.route] : undefined), 'job="cloudpilot-api"'])}}[${window(w)}]))))`,
  },
  {
    id: "app.latency_p99", scope: "platform", unit: "milliseconds", kinds: ["instant", "range"],
    build: (f, w) => `1000 * (histogram_quantile(0.99, sum by (le) (rate(cloudpilot_http_request_duration_seconds_bucket{${join([match("route", f.route ? [f.route] : undefined), 'job="cloudpilot-api"'])}}[${window(w)}]))))`,
  },
  {
    id: "app.in_flight", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: () => "cloudpilot_http_requests_in_flight",
  },

  // ---- Queue and worker ----
  {
    id: "queue.jobs", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: (f) => join(["cloudpilot_queue_jobs", join([eq("queue", f.queue), eq("state", f.state)])]),
  },
  {
    id: "queue.collection_success", scope: "platform", unit: "count", kinds: ["instant", "range"],
    freshnessMetric: "cloudpilot_queue_last_success_timestamp_seconds",
    build: () => "cloudpilot_queue_collection_success",
  },
  {
    id: "queue.freshness_seconds", scope: "platform", unit: "seconds", kinds: ["instant", "range"],
    build: () => "time() - cloudpilot_queue_last_success_timestamp_seconds",
  },
  {
    id: "worker.jobs_total", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: (f) => join(["cloudpilot_worker_jobs_total", join([eq("queue", f.queue), eq("job_type", f.jobType), eq("outcome", f.outcome)])]),
  },
  {
    id: "worker.job_duration_p95", scope: "platform", unit: "seconds", kinds: ["instant", "range"],
    build: (f, w) => `histogram_quantile(0.95, sum by (le) (rate(cloudpilot_worker_job_duration_seconds_bucket{${join([eq("queue", f.queue), eq("job_type", f.jobType), eq("outcome", f.outcome)])}}[${window(w)}])))`,
  },
  {
    id: "worker.stalls", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: (f) => join(["cloudpilot_worker_job_stalls_total", eq("queue", f.queue)]),
  },
  {
    id: "worker.in_flight", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: (f) => join(["cloudpilot_worker_jobs_in_flight", join([eq("queue", f.queue), eq("job_type", f.jobType)])]),
  },

  // ---- Infrastructure: containers (deployment-scoped; identity mapping pending 5.9.5.B) ----
  {
    id: "infra.container_running", scope: "deployment", unit: "count", kinds: ["instant", "range"],
    freshnessMetric: "cloudpilot_container_start_timestamp_seconds",
    build: (f) => join(["cloudpilot_container_running", eq("slot", f.slot)]),
  },
  {
    id: "infra.container_cpu_ratio", scope: "deployment", unit: "ratio", kinds: ["instant", "range"],
    build: (f) => join(["cloudpilot_container_cpu_utilization_ratio", eq("slot", f.slot)]),
  },
  {
    id: "infra.container_memory_bytes", scope: "deployment", unit: "bytes", kinds: ["instant", "range"],
    build: (f) => join(["cloudpilot_container_memory_usage_bytes", eq("slot", f.slot)]),
  },
  {
    id: "infra.container_network_receive_rate", scope: "deployment", unit: "bytes_per_second", kinds: ["instant", "range"],
    build: (f, w) => join([`rate(cloudpilot_container_network_receive_bytes_total{${eq("slot", f.slot)}}[${window(w)}])`]),
  },
  {
    id: "infra.container_network_transmit_rate", scope: "deployment", unit: "bytes_per_second", kinds: ["instant", "range"],
    build: (f, w) => join([`rate(cloudpilot_container_network_transmit_bytes_total{${eq("slot", f.slot)}}[${window(w)}])`]),
  },

  // ---- Infrastructure: PostgreSQL (platform-global) ----
  {
    id: "infra.postgres_connections", scope: "platform", unit: "connections", kinds: ["instant", "range"],
    build: () => "cloudpilot_postgres_connections",
  },
  {
    id: "infra.postgres_database_size_bytes", scope: "platform", unit: "bytes", kinds: ["instant", "range"],
    build: () => "cloudpilot_postgres_database_size_bytes",
  },
  {
    id: "infra.postgres_cache_hit_ratio", scope: "platform", unit: "ratio", kinds: ["instant", "range"],
    build: () => "cloudpilot_postgres_blocks_hit_total / (cloudpilot_postgres_blocks_hit_total + cloudpilot_postgres_blocks_read_total)",
  },
  {
    id: "infra.postgres_transaction_rate", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: (_f, w) => `rate(cloudpilot_postgres_transactions_committed_total[${window(w)}])`,
  },

  // ---- Infrastructure: Redis (platform-global) ----
  {
    id: "infra.redis_memory_bytes", scope: "platform", unit: "bytes", kinds: ["instant", "range"],
    build: () => "cloudpilot_redis_memory_used_bytes",
  },
  {
    id: "infra.redis_connected_clients", scope: "platform", unit: "connections", kinds: ["instant", "range"],
    build: () => "cloudpilot_redis_connected_clients",
  },
  {
    id: "infra.redis_command_rate", scope: "platform", unit: "operations_per_second", kinds: ["instant", "range"],
    build: (_f, w) => `rate(cloudpilot_redis_commands_processed_total[${window(w)}])`,
  },
  {
    id: "infra.redis_cache_hit_ratio", scope: "platform", unit: "ratio", kinds: ["instant", "range"],
    build: () => "cloudpilot_redis_keyspace_hits_total / (cloudpilot_redis_keyspace_hits_total + cloudpilot_redis_keyspace_misses_total)",
  },

  // ---- Health and recovery ----
  {
    id: "health.checks_total", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: (f) => join(["cloudpilot_health_checks_total", join([eq("outcome", f.outcome), eq("reason", f.reason)])]),
  },
  {
    id: "health.check_duration_p95", scope: "platform", unit: "seconds", kinds: ["instant", "range"],
    build: (f, w) => `histogram_quantile(0.95, sum by (le) (rate(cloudpilot_health_check_duration_seconds_bucket{${join([eq("outcome", f.outcome)])}}[${window(w)}])))`,
  },
  {
    id: "health.batch_total", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: (f) => join(["cloudpilot_health_monitor_batches_total", eq("outcome", f.outcome)]),
  },
  {
    id: "recovery.attempts_total", scope: "platform", unit: "count", kinds: ["instant", "range"],
    build: (f) => join(["cloudpilot_recovery_attempts_total", join([eq("trigger", f.trigger), eq("outcome", f.outcome)])]),
  },
  {
    id: "recovery.duration_p95", scope: "platform", unit: "seconds", kinds: ["instant", "range"],
    build: (f, w) => `histogram_quantile(0.95, sum by (le) (rate(cloudpilot_recovery_duration_seconds_bucket{${join([eq("trigger", f.trigger), eq("outcome", f.outcome)])}}[${window(w)}])))`,
  },
];

const byId = new Map(queryCatalog.map((entry) => [entry.id, entry]));

export function getCatalogEntry(id: string): CatalogEntry | undefined {
  return byId.get(id);
}

export function listCatalogIds(): readonly string[] {
  return queryCatalog.map((entry) => entry.id);
}

/** Build the PromQL for an allowlisted id. Throws on unknown id. */
export function buildQuery(id: string, filters: CatalogFilters = {}, rateWindowSeconds = 300): string {
  const entry = byId.get(id);
  if (!entry) throw Error("Unsupported monitoring query");
  return entry.build(filters, rateWindowSeconds);
}