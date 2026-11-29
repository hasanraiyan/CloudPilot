# Phase 5.9.5.D — Secure Platform Monitoring APIs

## Authorization and activation

The existing authorization model grants workspace roles only. Platform monitoring requires an explicit local operator grant and a valid database session. The server reads the absolute path in `PLATFORM_MONITORING_OPERATOR_FILE` on every authorization decision. Provision a regular file owned and writable only by the deployment administrator, readable by the API service identity, containing one lowercase user UUID per line. Blank lines are allowed. The reader rejects missing, unreadable, malformed or oversized files, and limits the grant list to 100 IDs and 4 KiB. Replace the file atomically when changing grants. The API revalidates the session and grants before each Prometheus read and again before returning results. No workspace role, client header, or workspace selection grants access. The change requires no database migration.

Both `MONITORING_API_ENABLED` and `PLATFORM_MONITORING_ENABLED` must be enabled. The latter defaults to false. No primary flags or services were changed. After separate rollout approval, provision the file, set the flags, and deploy the API with the trusted existing Prometheus address. To revoke an individual, remove their UUID atomically. To roll back exposure, clear the grant file immediately and deploy with the platform-specific flag disabled. Deployment monitoring flags and history policy remain independent.

## Routes and metrics

All routes are GETs under `/api/v1/monitoring/platform` and send `Cache-Control: private, no-store`. The overview defaults to its six listed metrics. Every other route requires a metric. Selecting a metric explicitly also works for the overview. For ranges, provide all of `startMs`, `endMs`, and `stepSeconds`, with a metric. Time bounds use Unix milliseconds, cannot end in the future, and are limited to seven days. The configured minimum step defaults to 15 seconds. Supported filter keys are `route`, `queue`, `state`, `jobType`, `trigger`, and `outcome`, each accepted only for applicable metrics. Route filters use exact matching against instrumented templates. Queue, job and state filters are finite enumerations.

| Route | Metrics |
| --- | --- |
| `/overview` | `platform.targets_up`, `platform.infra_backend_up`, `platform.infra_freshness_seconds`, `platform.worker_available`, `platform.health_monitoring_enabled`, `platform.automatic_recovery_enabled` |
| `/api` | `app.request_rate`, `app.error_rate`, `app.latency_p50`, `app.latency_p95`, `app.latency_p99`, `app.in_flight` |
| `/workers` | `platform.worker_available`, `worker.jobs_total`, `worker.job_duration_p95`, `worker.in_flight`, `worker.stalls` |
| `/queues` | `queue.jobs`, `queue.collection_success`, `queue.freshness_seconds` |
| `/postgresql` | `infra.postgres_connections`, `infra.postgres_database_size_bytes`, `infra.postgres_cache_hit_ratio`, `infra.postgres_transaction_rate`, PostgreSQL collection success and age via the platform infrastructure IDs |
| `/redis` | `infra.redis_memory_bytes`, `infra.redis_connected_clients`, `infra.redis_command_rate`, `infra.redis_cache_hit_ratio`, Redis collection success and age via the platform infrastructure IDs |
| `/health-recovery` | `health.checks_total`, `health.check_duration_p95`, `health.batch_total`, `recovery.attempts_total`, `recovery.duration_p95` |

API latency is in milliseconds. Worker, recovery and health latency is in seconds. API request rate uses requests per second. API 5xx and cache hit values are ratios on a 0–1 scale. The API returns raw ratios for a single presentation-layer conversion if percentages are needed. Observed idle request counters can yield rate zero. Error share is undefined with a zero request denominator. Recovery and health counters are process-local observation counts, can reset on restart, and cannot be read as counts of distinct deployments. Missing recovery samples carry no evidence about whether recovery occurred.

## Response, freshness, and limits

Successful responses use `{success:true,data:{group,metrics}}`. Each metric carries `id`, `unit`, `availability`, `evaluationTimeMs`, optional evidence through nullable `freshness`, and bounded series. Series contain allowlisted dimensions and `points:[{evaluationTimestampMs,value}]`. Tuple times are Prometheus evaluation timestamps. The API does not claim these are original sample timestamps. Original collection age is exposed when a single source can be assessed, and the age metrics provide historical age series. Endpoint addresses, arbitrary labels, PromQL, and raw upstream errors are excluded.

Availability values are `available`, `empty`, `stale`, `unavailable`, `timeout`, `busy`, and `unsupported`. Disabled requests return HTTP 503 with `MONITORING_DISABLED`. Unauthenticated sessions return 401, missing grants return 403, invalid parameters return 400, and the full operation deadline returns 504. Numeric samples are never zero-filled merely because data is missing. Queue and database values are gated at each query evaluation by matching source scrape, successful collection, and collection age of at most 45 seconds. Historical gaps remain absent. Current results rejected by the gate can report stale when the age signal proves it, and unavailable otherwise. Overview availability and capability gauges come from recent observations. Configuration alone provides no health evidence.

Each result is capped at 1,000 points total and 100 series, with no more than a 2 MiB upstream response per query. The overview runs at most six sequential queries. There are at most four admitted platform operations and four Prometheus queries in flight, with a ten-second operation deadline and at most four seconds per upstream query. There is no response or authorization cache. No platform query can select a deployment metric.

## Validation and remaining limitations

All 86 monitoring tests and the API TypeScript check passed. Isolated validation used the Express router and real query-client parser with injected sessions and transport, including the actual server-local grant reader. Revocation, role denial, invalid filters, response limits, missing data, timeout, and sample projection were covered. The existing deployment monitoring regression tests were included. A network-disabled Prometheus v3.13.5 fixture parsed the catalog and evaluated idle request rate, 5xx ratio, automatic recovery capability and queue freshness through success, failure and stale retention. The fixture used synthetic samples and no primary scrape targets.

Protected listener PIDs, CloudPilot container IDs and states, and the four persistent volumes matched before and after isolated validation. The primary API and worker remained on PIDs 5916 and 29868. A primary API parent process runs tsx watch, so the changes remain uncommitted in the isolated worktree. The primary checkout is unchanged. No shared build artifacts were rewritten. Platform and deployment production activation remain separate rollout work. No monitoring dashboard, alerting, network rates, durable history or recovery controls were added.
