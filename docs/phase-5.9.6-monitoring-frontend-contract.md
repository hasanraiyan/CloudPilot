# Phase 5.9.6 — Monitoring frontend contract

## Access

Use authenticated GET requests with the CloudPilot session cookie. Include credentials when making approved cross-origin requests. The API resolves workspace context from the server-side session. Deployment routes require membership and project/deployment ownership in the active workspace. A foreign or missing deployment returns the same 404. Platform routes require a separate explicit operator grant. Workspace roles grant no platform access. Handle 401 as session expiry or sign-in and 403 as unavailable platform permission. An authenticated request can still receive a feature-disabled response.

## Deployment endpoints

Prefix: `/api/v1/projects/:projectId/deployments/:deploymentId/monitoring`.

| Suffix | Parameters | Response data |
| --- | --- | --- |
| `/overview` | None | `availability`, nullable `latestObservationMs`, `freshnessMs`, `metrics.current`, `metrics.history`, and `history` limits and enablement |
| `/current` | `metric` | `status`, `metric`, `unit`, `segments[].points[]` |
| `/history` | `metric`, `startMs`, `endMs` | Same data shape, with ordered segments and null values where observations or deltas are unavailable |

Each point uses `timestampMs` for actual collection time and `value` for a number or null. Time bounds are positive 13-digit Unix milliseconds, inclusive, with no future endpoint and a maximum 20-minute span. Cadence is fixed at ten seconds. Do not send a step, slot, workspace, runtime identifier or PromQL. History has at most 120 records and 96 KiB upstream, with at most eight retained slots, and is lost when the collector restarts.

| ID | Unit | Availability by mode |
| --- | --- | --- |
| `infra.container_running` | `count` (0 or 1) | Current and history |
| `infra.container_memory_bytes` | `bytes` | Current and history |
| `infra.container_memory_limit_bytes` | `bytes` | Current and history when verified |
| `infra.container_memory_utilization_ratio` | `ratio` (0–1) | Current and history when both inputs are verified |
| `infra.container_cpu_ratio` | `percentage` of one logical core | History only, can exceed 100% |

Network rates are unsupported. Keep memory limits and utilization empty when missing. The CPU ID is historical naming. Its wire value is already percentage and must be displayed as-is.

Synthetic deployment fixture, documentation only:

```http
GET /api/v1/projects/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/deployments/cccccccc-cccc-4ccc-8ccc-cccccccccccc/monitoring/history?metric=infra.container_cpu_ratio&startMs=1700000000000&endMs=1700000020000
```

```json
{"success":true,"data":{"status":"available","metric":"infra.container_cpu_ratio","unit":"percentage","segments":[{"points":[{"timestampMs":1700000000000,"value":null},{"timestampMs":1700000010000,"value":150}]}]}}
```

## Platform endpoints

Prefix: `/api/v1/monitoring/platform`. The overview defaults to all six metrics in its group. The other routes require one `metric`. For history, pass `metric`, `startMs`, `endMs` and `stepSeconds` together. The maximum range is seven days, default minimum step is 15 seconds, and the query caps are 1,000 total points, 100 series and 2 MiB upstream. A long interval may require a coarser step. Use only route-specific allowlisted filter keys documented in the Phase D record.

| Suffix | Supported IDs and units |
| --- | --- |
| `/overview` | `platform.targets_up`, `platform.infra_backend_up`, `platform.worker_available`, `platform.health_monitoring_enabled`, `platform.automatic_recovery_enabled` use count. `platform.infra_freshness_seconds` uses seconds. |
| `/api` | `app.request_rate` requests per second, `app.error_rate` 5xx ratio, `app.latency_p50`, `app.latency_p95`, `app.latency_p99` milliseconds, `app.in_flight` count. |
| `/workers` | `platform.worker_available`, `worker.jobs_total`, `worker.in_flight`, `worker.stalls` count. `worker.job_duration_p95` seconds. |
| `/queues` | `queue.jobs`, `queue.collection_success` count. `queue.freshness_seconds` seconds. |
| `/postgresql` | `infra.postgres_connections` connections, `infra.postgres_database_size_bytes` bytes, `infra.postgres_cache_hit_ratio` ratio, `infra.postgres_transaction_rate` operations per second. Also `platform.infra_backend_up` and `platform.infra_freshness_seconds` scoped to PostgreSQL. |
| `/redis` | `infra.redis_memory_bytes` bytes, `infra.redis_connected_clients` connections, `infra.redis_command_rate` operations per second, `infra.redis_cache_hit_ratio` ratio. Also `platform.infra_backend_up` and `platform.infra_freshness_seconds` scoped to Redis. |
| `/health-recovery` | `health.checks_total`, `health.batch_total`, `recovery.attempts_total` count. `health.check_duration_p95` and `recovery.duration_p95` seconds. |

Platform points use `evaluationTimestampMs`, a Prometheus evaluation time rather than original collection time. `evaluationTimeMs` on the metric is the request evaluation reference. `freshness` may be null or contain a maximum collection age and a nullable measured age. Convert a raw ratio to a display percent once. Counter totals represent observations, can reset, and give no count of unique deployments. Missing recovery metrics convey no evidence of whether recovery occurred.

Synthetic platform fixture, documentation only:

```http
GET /api/v1/monitoring/platform/api?metric=app.error_rate
```

```json
{"success":true,"data":{"group":"api","metrics":[{"id":"app.error_rate","unit":"ratio","availability":"available","evaluationTimeMs":1700000000000,"freshness":null,"series":[{"labels":{},"points":[{"evaluationTimestampMs":1700000000000,"value":0.25}]}]}]}}
```

## UI state and polling

- Show loading while a request is pending. Preserve explicit empty, stale, unavailable, disabled, timeout, busy and unsupported states. A legitimate numeric zero remains a measurement. Empty or missing is never zero.
- Deployment reports `empty` in successful data and `MONITORING_STALE`, `MONITORING_UNAVAILABLE`, `MONITORING_DISABLED`, or `MONITORING_RUNTIME_MISSING` in the error envelope. The overview carries authorized data availability separately. Platform metrics can carry per-metric availability inside a successful response. HTTP failures use `{success:false,error:{code,message}}`.
- Treat 400 as invalid controls or unsupported selection, 401 as session loss, platform 403 as insufficient privilege, and deployment 404 as absent or inaccessible. Stop polling on disabled, forbidden or unauthenticated responses. Back off for busy, unavailable and timeout.
- Poll current deployment data no faster than once per ten seconds and current platform data no faster than once per 15 seconds per visible view. Refresh historical charts on range change or at a slower cadence, such as 30–60 seconds for a moving window. Avoid overlapping requests and pause in background tabs.
- Start a new line for every deployment segment. Break at nulls and missing evaluations. Never interpolate across an identity boundary or display synthetic chart points. Example payloads in this document are documentation fixtures only.
