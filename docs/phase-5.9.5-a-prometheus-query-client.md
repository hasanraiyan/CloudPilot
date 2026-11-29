# Phase 5.9.5.A — Secure Prometheus Query Client

Baseline HEAD `278c408`, tree clean at start. This phase adds an internal, backend-only Prometheus query client and allowlisted metric catalog that will back CloudPilot's native Monitoring dashboard in later phases. No public route, frontend change, alerting or recovery activation was added. No root `.env` change and no schema migration.

## Architecture and configuration
New module `apps/api/src/monitoring/`:
- `config.ts` — `loadMonitoringConfig(source)` validates and freezes configuration (zod, matching existing env conventions). Disabled by default.
- `contracts.ts` — typed request/result contracts and `CatalogFilters`.
- `catalog.ts` — allowlisted query catalog (stable ids → fixed PromQL templates built from actual metric families).
- `validation.ts` — request/parameter/time/point validation; rejects unsupported ids and unsafe label values.
- `prometheus-client.ts` — `PrometheusClient` with bounded, redirect-rejecting, concurrency-limited execution and strict parsing.
- `index.ts` — barrel export.

Configuration defaults (validated at startup; invalid URLs/protocols rejected):
```
MONITORING_API_ENABLED=false
PROMETHEUS_BASE_URL=http://127.0.0.1:9090      # http/https only, no credentials/query/fragment
PROMETHEUS_QUERY_TIMEOUT_MS=5000
PROMETHEUS_MAX_CONCURRENT_QUERIES=4
PROMETHEUS_MAX_RANGE_SECONDS=604800
PROMETHEUS_MIN_STEP_SECONDS=15
PROMETHEUS_MAX_POINTS=1000
PROMETHEUS_MAX_SERIES=100
PROMETHEUS_MAX_RESPONSE_BYTES=2097152
```
The upstream endpoint is always the trusted server-configured Prometheus; it is never accepted from a request.

## Query catalog (actual metric mappings)
Platform availability: `platform.targets_up` (`up`), `platform.infra_backend_up` (`cloudpilot_infra_backend_up`), `platform.infra_freshness_seconds` (`time()-cloudpilot_infra_last_success_timestamp_seconds`), `platform.worker_available`, `platform.health_monitoring_enabled`, `platform.automatic_recovery_enabled`.

Application performance (`job="cloudpilot-api"`): `app.request_rate`, `app.error_rate` (5xx ratio), `app.latency_p50/p95/p99` (histogram_quantile on `cloudpilot_http_request_duration_seconds_bucket`), `app.in_flight` (`cloudpilot_http_requests_in_flight`).

Queue/worker: `queue.jobs` (`cloudpilot_queue_jobs{queue,state}`), `queue.collection_success`, `queue.freshness_seconds`, `worker.jobs_total` (`cloudpilot_worker_jobs_total{queue,job_type,outcome}`), `worker.job_duration_p95`, `worker.stalls` (`cloudpilot_worker_job_stalls_total`), `worker.in_flight`.

Infrastructure — containers (deployment-scoped): `infra.container_running`, `infra.container_cpu_ratio`, `infra.container_memory_bytes`, `infra.container_network_receive_rate`, `infra.container_network_transmit_rate`. PostgreSQL (platform): `infra.postgres_connections`, `infra.postgres_database_size_bytes`, `infra.postgres_cache_hit_ratio`, `infra.postgres_transaction_rate`. Redis (platform): `infra.redis_memory_bytes`, `infra.redis_connected_clients`, `infra.redis_command_rate`, `infra.redis_cache_hit_ratio`.

Health/recovery: `health.checks_total{outcome,reason}`, `health.check_duration_p95`, `health.batch_total{outcome}`, `recovery.attempts_total{trigger,outcome}`, `recovery.duration_p95` (`cloudpilot_recovery_attempts_total` / `cloudpilot_recovery_duration_seconds`; absent until a qualifying recovery occurs, which is expected).

All names/labels were taken from the live Prometheus `__name__` index and the worker/API/infra metric instruments; none were invented.

## Metric identity safety (container slots)
Existing Docker infrastructure metrics use bounded reusable `slot` labels (1–8). A slot number is **not** a deployment or workspace identity. Container queries are marked `scope: "deployment"` and MUST NOT be attributed to a deployment/workspace until Phase 5.9.5.B implements verified identity mapping. The current slot owner is not assumed to have owned historical samples. No workspace/deployment/container IDs were added to metric labels. Platform-global metrics are `scope: "platform"` and must not be exposed to ordinary workspace users.

## Security boundaries
- No public monitoring endpoint; client and catalog are internal backend components only.
- No arbitrary PromQL from external users: only allowlisted ids with enumerated/pattern-validated label values are interpolated into fixed templates (route `^[A-Za-z0-9/_.:\-]{1,160}$`, label values `^[a-z0-9_:.]{1,48}$`, slot integer 1–8).
- No user-controlled upstream destination; `redirect: "error"` prevents redirect bypass.
- No credential or raw upstream error leakage: failures normalize to typed statuses with non-sensitive messages; upstream bodies are never returned.
- No cross-workspace exposure; no auth weakening; no schema migration.
- Workspace authorization and runtime identity mapping are mandatory before any deployment-scoped metrics API is exposed.

## Timeouts, limits and admission
Bounded request timeout (`AbortSignal.timeout`), external `AbortSignal` cancellation, capped response size, max series/points, and fail-fast concurrency admission (over `PROMETHEUS_MAX_CONCURRENT_QUERIES` → `busy`). No unbounded retries.

## Data availability semantics
`QueryResult.status` distinguishes `ok`, `empty`, `stale` (reserved for the presentation layer via freshness queries), `unsupported`, `disabled`, `unavailable`, `timeout`, `invalid_upstream`, `invalid_request`, `busy`. Timestamps and units are preserved; non-finite upstream values (`NaN`/`Infinity`) become `null`; missing data is never converted to zero and samples are never interpolated. Ratios are kept 0..1 internally and converted to percentages exactly once at presentation.

## Percentage/unit follow-up
Grafana's API HTTP 5xx ratio axis shows 10000% because a 0..1 ratio is rendered as a percentage without the /100 convention in that panel's unit config. Recorded as a presentation defect to fix in a later phase; active Grafana provisioning was not modified here.

## Automated tests
`apps/api/test/monitoring-query-client.test.ts` (mock Prometheus via `node:http`): 19 tests pass — instant, range, empty vs zero, NaN/Infinity→null, malformed JSON, HTTP 500, redirect rejection, unreachable, timeout, external cancellation, disabled, invalid config, unsupported id, injection rejection, excessive range/points, oversized response, concurrency busy, ratio semantics. `npm run typecheck -w @cloudpilot/api` exits 0.

## Read-only live smoke (primary Prometheus)
Bounded read-only queries via the client against `http://127.0.0.1:9090` (no artificial traffic): `platform.targets_up`→6 series (prometheus=1); `platform.worker_available`=1; `platform.automatic_recovery_enabled`=0; `infra.postgres_connections`=5; `infra.redis_connected_clients`=9; `queue.collection_success`=1 (freshness 8.2s); `health.checks_total{failed,CONTAINER_NOT_RUNNING}`=180 (the exited demo runtime); `app.in_flight`=0; `infra.container_running{slot="1"}`=0 (exited, correctly not running); a 2-minute `infra.container_cpu_ratio` range returned `empty` (no samples for the stopped slot — observation-dependent, not zero).

## Protected infrastructure comparison
Unchanged: demo `f9144585eb87` and validation `64376e6449f1` remain `exited` (pre-existing); PostgreSQL `f887ca72cb1b` and Redis `3e42c98d87c9` running; Prometheus `872fdaf97c7d` up with volume intact; frontend PID 32716, API 28480, Grafana 28536; ports 3000/3001/8000/5433/6379/9090/9464/9465/9470-9472 all listening; all six targets UP; `AUTO_RECOVERY_ENABLED=false`; root `.env` untouched. Only new files were added.

## Remaining limitations
- No public routes yet; workspace authorization + identity mapping (5.9.5.B) are prerequisites for any deployment-scoped metrics API.
- Recovery/worker-job metrics are absent until real events occur (expected; not fabricated).
- `stale` status is reserved; the presentation layer derives it from the freshness queries.
- Grafana 5xx ratio axis (10000%) is a known presentation defect for a later phase.

## Readiness
PHASE 5.9.5.A PASSED — SECURE PROMETHEUS QUERY CLIENT READY. Ready for Phase 5.9.5.B (workspace-authorized, identity-mapped deployment metrics).