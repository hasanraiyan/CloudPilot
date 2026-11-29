# Phase 5.9.4 Grafana integration

## Architecture

Work began on clean `main` at `96001ab`, matching `origin/main`. The primary Prometheus API reported all six existing targets UP. Dashboards use the actual CloudPilot metric families.

The opt-in Compose overlay adds Grafana OSS 13.3.2 to the existing monitoring bridge, with a loopback binding at `127.0.0.1:3001`. The stable datasource UID `cloudpilot-prometheus` uses server-side access to `http://prometheus:9090` and a 15-second minimum sample interval. Grafana never reads application or infrastructure scrape credentials or connects directly to Docker, PostgreSQL, or Redis. [Grafana OSS release](https://grafana.com/grafana/download/13.3.2?edition=oss&platform=docker)

The Grafana data volume at `/var/lib/grafana` stores SQLite and user preferences. Provisioning and dashboard mounts are read-only. Dashboard changes go through Git. The container has a read-only root, a bounded 32 MiB `/tmp`, all Linux capabilities dropped and no-new-privileges. It uses the image's non-root user, with limits of one CPU, 512 MiB, and 128 PIDs.

Anonymous access, signup, embedding, public dashboards, and snapshots are disabled. Create the separate first-start password file outside Git, with a private Windows ACL. First-start configuration initializes a fresh volume. An existing Grafana account requires explicit password rotation. Loopback HTTP is for authorized platform operators. Remote production use requires transport security and a production authentication policy. Tenant access belongs behind authorized CloudPilot backend APIs. [Grafana configuration](https://grafana.com/docs/grafana/latest/setup-grafana/configure-grafana/)

## Dashboard semantics

The seven dashboards use stable UIDs, native panels, consistent units, navigation links, a one-hour default range and 30-second refresh. Route, queue, job type, slot and target filters use bounded labels. Dashboard filters are navigation aids.

Percentiles aggregate histogram bucket rates and require observations. HTTP error rates can show zero if the request stream is observable and no matching error series exists. Ratios require a positive denominator. Missing samples remain unavailable, and disabled recovery is an intentional configuration state. The 80% and 95% gauge thresholds are operator guidance without production SLOs.

Queue and infrastructure resource panels require a successful collection and snapshot age under 45 seconds. Separate health and freshness panels show why retained data is hidden. Docker supports eight configured slots. The resource series are filtered to the container start timestamp at the end of the range, and CPU/network rates exclude samples crossing a different start epoch. Select a range ending in a prior epoch to view that runtime. A future workspace-authorized monitoring backend must map runtime generations explicitly.

## Dashboard metric map

Each provisioned panel description explains its semantics. The queries below are the expressions in the checked-in JSON.

### CloudPilot API Performance

| Panel | PromQL |
| --- | --- |
| Requests per second | `sum (rate(cloudpilot_http_requests_total{route=~"${route:regex}"}[$__rate_interval]))` |
| Requests in selected window | `sum (increase(cloudpilot_http_requests_total{route=~"${route:regex}"}[$__range]))` |
| Status distribution | `sum by (status) (rate(cloudpilot_http_requests_total{route=~"${route:regex}"}[$__rate_interval]))` |
| HTTP 4xx and 5xx | `(sum (rate(cloudpilot_http_requests_total{route=~"${route:regex}",status=~"4.."}[$__rate_interval]))) or (0 * (sum (rate(cloudpilot_http_requests_total{route=~"${route:regex}"}[$__rate_interval]))))`<br>`(sum (rate(cloudpilot_http_requests_total{route=~"${route:regex}",status=~"5.."}[$__rate_interval]))) or (0 * (sum (rate(cloudpilot_http_requests_total{route=~"${route:regex}"}[$__rate_interval]))))` |
| Requests in flight | `cloudpilot_http_requests_in_flight` |
| Request rate by route | `sum by (route) (rate(cloudpilot_http_requests_total{route=~"${route:regex}"}[$__rate_interval]))` |
| Request latency percentiles | `1000 * (histogram_quantile(0.5, sum by (le) (rate(cloudpilot_http_request_duration_seconds_bucket{route=~"${route:regex}"}[$__rate_interval]))) and on() (sum (rate(cloudpilot_http_request_duration_seconds_count{route=~"${route:regex}"}[$__rate_interval])) > 0))`<br>`1000 * (histogram_quantile(0.95, sum by (le) (rate(cloudpilot_http_request_duration_seconds_bucket{route=~"${route:regex}"}[$__rate_interval]))) and on() (sum (rate(cloudpilot_http_request_duration_seconds_count{route=~"${route:regex}"}[$__rate_interval])) > 0))`<br>`1000 * (histogram_quantile(0.99, sum by (le) (rate(cloudpilot_http_request_duration_seconds_bucket{route=~"${route:regex}"}[$__rate_interval]))) and on() (sum (rate(cloudpilot_http_request_duration_seconds_count{route=~"${route:regex}"}[$__rate_interval])) > 0))` |
| API resident memory | `process_resident_memory_bytes{job="cloudpilot-api"}` |
| API process CPU | `rate(process_cpu_seconds_total{job="cloudpilot-api"}[$__rate_interval])` |
| Event loop lag P99 | `1000 * nodejs_eventloop_lag_p99_seconds{job="cloudpilot-api"}` |
| Garbage collection P95 | `1000 * (histogram_quantile(0.95, sum by (le, kind) (rate(nodejs_gc_duration_seconds_bucket{job="cloudpilot-api"}[$__rate_interval]))) and on(kind) (sum by (kind) (rate(nodejs_gc_duration_seconds_count{job="cloudpilot-api"}[$__rate_interval])) > 0))` |

### CloudPilot Docker Containers

| Panel | PromQL |
| --- | --- |
| Docker collector | `cloudpilot_infra_backend_up{job="cloudpilot-containers"}` |
| Docker collection age | `time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"}` |
| Managed slots present | `(cloudpilot_container_present{slot=~"${slot:regex}"}) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |
| Running status | `(cloudpilot_container_running{slot=~"${slot:regex}"}) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |
| Container start | `1000 * (((cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"}) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45))` |
| Restart count | `((cloudpilot_container_restarts_total{slot=~"${slot:regex}"}) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |
| CPU utilization | `100 * (((cloudpilot_container_cpu_utilization_ratio{slot=~"${slot:regex}"}) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45))` |
| Cumulative CPU time | `((cloudpilot_container_cpu_usage_seconds_total{slot=~"${slot:regex}"}) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |
| Raw memory usage and configured limit | `((cloudpilot_container_memory_usage_bytes{slot=~"${slot:regex}"}) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)`<br>`((cloudpilot_container_memory_limit_bytes{slot=~"${slot:regex}"}) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |
| Memory utilization | `(((cloudpilot_container_memory_usage_bytes{slot=~"${slot:regex}"}) / (cloudpilot_container_memory_limit_bytes{slot=~"${slot:regex}"}) and ((cloudpilot_container_memory_limit_bytes{slot=~"${slot:regex}"}) > 0)) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |
| Network receive throughput | `((rate(cloudpilot_container_network_receive_bytes_total{slot=~"${slot:regex}"}[$__rate_interval]) and on(job, instance, slot) (changes(cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"}[$__rate_interval]) == 0) and on(job, instance, slot) (count_over_time(cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"}[$__rate_interval]) >= 2)) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |
| Network transmit throughput | `((rate(cloudpilot_container_network_transmit_bytes_total{slot=~"${slot:regex}"}[$__rate_interval]) and on(job, instance, slot) (changes(cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"}[$__rate_interval]) == 0) and on(job, instance, slot) (count_over_time(cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"}[$__rate_interval]) >= 2)) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |
| Container uptime | `((cloudpilot_container_uptime_seconds{slot=~"${slot:regex}"}) and on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} == on(job, instance, slot) (cloudpilot_container_start_timestamp_seconds{slot=~"${slot:regex}"} @ end()))) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |

### CloudPilot Health and Recovery

| Panel | PromQL |
| --- | --- |
| Health monitoring | `cloudpilot_worker_health_monitoring_enabled` |
| Automatic recovery | `cloudpilot_worker_automatic_recovery_enabled` |
| Recorded health checks | `sum by (outcome) (rate(cloudpilot_health_checks_total[$__rate_interval]))` |
| Check failures by reason | `sum by (reason) (rate(cloudpilot_health_checks_total{outcome="failed"}[$__rate_interval]))` |
| Health check duration | `histogram_quantile(0.5, sum by (le) (rate(cloudpilot_health_check_duration_seconds_bucket[$__rate_interval]))) and on() (sum (rate(cloudpilot_health_check_duration_seconds_count[$__rate_interval])) > 0)`<br>`histogram_quantile(0.95, sum by (le) (rate(cloudpilot_health_check_duration_seconds_bucket[$__rate_interval]))) and on() (sum (rate(cloudpilot_health_check_duration_seconds_count[$__rate_interval])) > 0)`<br>`histogram_quantile(0.99, sum by (le) (rate(cloudpilot_health_check_duration_seconds_bucket[$__rate_interval]))) and on() (sum (rate(cloudpilot_health_check_duration_seconds_count[$__rate_interval])) > 0)` |
| Scheduler batch outcomes | `sum by (outcome) (rate(cloudpilot_health_monitor_batches_total[$__rate_interval]))` |
| Scheduler infrastructure errors | `sum (rate(cloudpilot_health_monitor_batches_total{outcome="infrastructure_error"}[$__rate_interval]))` |
| Recovery outcomes by trigger | `sum by (trigger, outcome) (rate(cloudpilot_recovery_attempts_total[$__rate_interval]))` |
| Manual and automatic observations | `sum by (trigger) (increase(cloudpilot_recovery_attempts_total[$__range]))` |
| Recovery duration P95 | `histogram_quantile(0.95, sum by (le, trigger) (rate(cloudpilot_recovery_duration_seconds_bucket[$__rate_interval]))) and on(trigger) (sum by (trigger) (rate(cloudpilot_recovery_duration_seconds_count[$__rate_interval])) > 0)` |
| Recovery failure reasons | `sum by (trigger, reason) (rate(cloudpilot_recovery_attempts_total{outcome="FAILED"}[$__rate_interval]))` |

### CloudPilot Platform Overview

| Panel | PromQL |
| --- | --- |
| Scrape targets | `up{job=~"prometheus\|cloudpilot-api\|cloudpilot-worker\|cloudpilot-containers\|cloudpilot-postgres\|cloudpilot-redis",job=~"${target_job:regex}"}` |
| Infrastructure backends | `cloudpilot_infra_backend_up` |
| Deployment worker | `cloudpilot_worker_available` |
| Health monitoring | `cloudpilot_worker_health_monitoring_enabled` |
| Automatic recovery | `cloudpilot_worker_automatic_recovery_enabled` |
| Running containers | `(cloudpilot_container_running) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-containers"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-containers"} < 45)` |
| API request rate | `sum (rate(cloudpilot_http_requests_total[$__rate_interval]))` |
| API HTTP 5xx ratio | `((sum (rate(cloudpilot_http_requests_total{status=~"5.."}[$__rate_interval]))) or (0 * (sum (rate(cloudpilot_http_requests_total[$__rate_interval]))))) / (sum (rate(cloudpilot_http_requests_total[$__rate_interval]))) and ((sum (rate(cloudpilot_http_requests_total[$__rate_interval]))) > 0)` |
| API P95 latency | `1000 * (histogram_quantile(0.95, sum by (le) (rate(cloudpilot_http_request_duration_seconds_bucket[$__rate_interval]))) and on() (sum (rate(cloudpilot_http_request_duration_seconds_count[$__rate_interval])) > 0))` |
| Pending BullMQ jobs | `sum by (queue) ((cloudpilot_queue_jobs{state=~"waiting\|active\|delayed\|prioritized\|waiting-children"}) and on(job, instance) (cloudpilot_queue_collection_success == 1) and on(job, instance) (time() - cloudpilot_queue_last_success_timestamp_seconds < 45))` |
| PostgreSQL connections | `(cloudpilot_postgres_connections) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Redis memory | `(cloudpilot_redis_memory_used_bytes) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)` |
| Infrastructure collection age | `time() - cloudpilot_infra_last_success_timestamp_seconds` |
| Queue collection age | `time() - cloudpilot_queue_last_success_timestamp_seconds` |
| Prometheus CPU | `rate(process_cpu_seconds_total{job="prometheus"}[$__rate_interval])` |
| Prometheus resident memory | `process_resident_memory_bytes{job="prometheus"}` |
| Prometheus head series | `prometheus_tsdb_head_series{job="prometheus"}` |

### CloudPilot PostgreSQL

| Panel | PromQL |
| --- | --- |
| PostgreSQL backend | `cloudpilot_infra_backend_up{job="cloudpilot-postgres"}` |
| PostgreSQL collection age | `time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"}` |
| Database size | `(cloudpilot_postgres_database_size_bytes) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Postmaster uptime | `(cloudpilot_postgres_uptime_seconds) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Database connections and server limit | `(cloudpilot_postgres_connections) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)`<br>`(cloudpilot_postgres_max_connections) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Monitored database share of server limit | `((cloudpilot_postgres_connections) / (cloudpilot_postgres_max_connections) and ((cloudpilot_postgres_max_connections) > 0)) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Transaction rate | `(rate(cloudpilot_postgres_transactions_committed_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)`<br>`(rate(cloudpilot_postgres_transactions_rolled_back_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Buffer cache hit ratio | `((rate(cloudpilot_postgres_blocks_hit_total[$__rate_interval])) / ((rate(cloudpilot_postgres_blocks_hit_total[$__rate_interval]) + rate(cloudpilot_postgres_blocks_read_total[$__rate_interval]))) and (((rate(cloudpilot_postgres_blocks_hit_total[$__rate_interval]) + rate(cloudpilot_postgres_blocks_read_total[$__rate_interval]))) > 0)) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Blocks read per second | `(rate(cloudpilot_postgres_blocks_read_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Deadlocks in selected window | `(increase(cloudpilot_postgres_deadlocks_total[$__range])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Temporary files created | `(rate(cloudpilot_postgres_temp_files_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |
| Temporary bytes written | `(rate(cloudpilot_postgres_temp_bytes_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-postgres"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-postgres"} < 45)` |

### CloudPilot Redis

| Panel | PromQL |
| --- | --- |
| Redis backend | `cloudpilot_infra_backend_up{job="cloudpilot-redis"}` |
| Redis collection age | `time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"}` |
| Connected clients | `(cloudpilot_redis_connected_clients) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)` |
| Redis uptime | `(cloudpilot_redis_uptime_seconds) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)` |
| Used memory and configured maximum | `(cloudpilot_redis_memory_used_bytes) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)`<br>`(cloudpilot_redis_max_memory_bytes > 0) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)` |
| Memory utilization | `((cloudpilot_redis_memory_used_bytes) / (cloudpilot_redis_max_memory_bytes) and ((cloudpilot_redis_max_memory_bytes) > 0)) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)` |
| Commands and operations per second | `(rate(cloudpilot_redis_commands_processed_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)`<br>`(cloudpilot_redis_operations_per_second) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)` |
| Cache hits and misses | `(rate(cloudpilot_redis_keyspace_hits_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)`<br>`(rate(cloudpilot_redis_keyspace_misses_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)` |
| Cache hit ratio | `((rate(cloudpilot_redis_keyspace_hits_total[$__rate_interval])) / ((rate(cloudpilot_redis_keyspace_hits_total[$__rate_interval]) + rate(cloudpilot_redis_keyspace_misses_total[$__rate_interval]))) and (((rate(cloudpilot_redis_keyspace_hits_total[$__rate_interval]) + rate(cloudpilot_redis_keyspace_misses_total[$__rate_interval]))) > 0)) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)` |
| Evicted and expired keys | `(rate(cloudpilot_redis_evicted_keys_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)`<br>`(rate(cloudpilot_redis_expired_keys_total[$__rate_interval])) and on(job, instance) (cloudpilot_infra_backend_up{job="cloudpilot-redis"} == 1) and on(job, instance) (time() - cloudpilot_infra_last_success_timestamp_seconds{job="cloudpilot-redis"} < 45)` |

### CloudPilot Worker and BullMQ

| Panel | PromQL |
| --- | --- |
| Deployment worker | `cloudpilot_worker_available` |
| Queue collection success | `cloudpilot_queue_collection_success` |
| Queue snapshot age | `time() - cloudpilot_queue_last_success_timestamp_seconds` |
| Queue counts by state | `(cloudpilot_queue_jobs{queue=~"${queue:regex}"}) and on(job, instance) (cloudpilot_queue_collection_success == 1) and on(job, instance) (time() - cloudpilot_queue_last_success_timestamp_seconds < 45)` |
| Waiting, active and delayed jobs | `(cloudpilot_queue_jobs{queue=~"${queue:regex}",state=~"waiting\|active\|delayed"}) and on(job, instance) (cloudpilot_queue_collection_success == 1) and on(job, instance) (time() - cloudpilot_queue_last_success_timestamp_seconds < 45)` |
| Retained completed and failed jobs | `(cloudpilot_queue_jobs{queue=~"${queue:regex}",state=~"completed\|failed"}) and on(job, instance) (cloudpilot_queue_collection_success == 1) and on(job, instance) (time() - cloudpilot_queue_last_success_timestamp_seconds < 45)` |
| Execution attempt rate | `sum by (queue, job_type) (rate(cloudpilot_worker_jobs_total{queue=~"${queue:regex}",job_type=~"${job_type:regex}"}[$__rate_interval]))` |
| First and subsequent attempts | `sum by (attempt) (rate(cloudpilot_worker_jobs_total{queue=~"${queue:regex}",job_type=~"${job_type:regex}"}[$__rate_interval]))` |
| Attempt outcomes | `sum by (outcome) (rate(cloudpilot_worker_jobs_total{queue=~"${queue:regex}",job_type=~"${job_type:regex}"}[$__rate_interval]))` |
| Execution duration | `histogram_quantile(0.5, sum by (le) (rate(cloudpilot_worker_job_duration_seconds_bucket{queue=~"${queue:regex}",job_type=~"${job_type:regex}"}[$__rate_interval]))) and on() (sum (rate(cloudpilot_worker_job_duration_seconds_count{queue=~"${queue:regex}",job_type=~"${job_type:regex}"}[$__rate_interval])) > 0)`<br>`histogram_quantile(0.95, sum by (le) (rate(cloudpilot_worker_job_duration_seconds_bucket{queue=~"${queue:regex}",job_type=~"${job_type:regex}"}[$__rate_interval]))) and on() (sum (rate(cloudpilot_worker_job_duration_seconds_count{queue=~"${queue:regex}",job_type=~"${job_type:regex}"}[$__rate_interval])) > 0)`<br>`histogram_quantile(0.99, sum by (le) (rate(cloudpilot_worker_job_duration_seconds_bucket{queue=~"${queue:regex}",job_type=~"${job_type:regex}"}[$__rate_interval]))) and on() (sum (rate(cloudpilot_worker_job_duration_seconds_count{queue=~"${queue:regex}",job_type=~"${job_type:regex}"}[$__rate_interval])) > 0)` |
| Stalled events | `rate(cloudpilot_worker_job_stalls_total{queue=~"${queue:regex}"}[$__rate_interval])` |
| In-flight worker executions | `sum by (queue) (cloudpilot_worker_jobs_in_flight{queue=~"${queue:regex}",job_type=~"${job_type:regex}"})` |
| Worker RSS | `process_resident_memory_bytes{job="cloudpilot-worker"}` |
| Worker CPU | `rate(process_cpu_seconds_total{job="cloudpilot-worker"}[$__rate_interval])` |

## Primary activation and rollback

Port 3001 was available at preflight. After explicit approval, create a private password in PowerShell 7 and start only Grafana. Use the existing application and infrastructure token-file environment settings in the Compose session.

```powershell
$private = Join-Path $env:LOCALAPPDATA 'CloudPilot'
New-Item -ItemType Directory -Force $private | Out-Null
$path = Join-Path $private 'grafana-admin.password'
if (Test-Path -LiteralPath $path) { throw 'Grafana password file already exists' }
$secret = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
[IO.File]::WriteAllText($path, $secret)
Remove-Variable secret
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
icacls $path /inheritance:r /grant:r "${identity}:(R,W)" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Grafana password ACL could not be restricted' }
$env:CLOUDPILOT_GRAFANA_PASSWORD_FILE = $path

$base = 'infrastructure/monitoring/docker-compose.yml'
$app = 'infrastructure/monitoring/docker-compose.metrics.yml'
$infra = 'infrastructure/monitoring/docker-compose.infrastructure.yml'
$grafana = 'infrastructure/monitoring/docker-compose.grafana.yml'

docker compose -f $base -f $app -f $infra -f $grafana config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Invalid combined Compose configuration' }
docker compose -f $base -f $app -f $infra -f $grafana up -d --no-deps --wait --wait-timeout 240 grafana
Invoke-WebRequest http://127.0.0.1:3001/api/health
```

Sign in locally as cloudpilot-admin. Check the provisioned datasource, all seven dashboard routes and the Prometheus target inventory. Compare protected container IDs, start times and original historical samples. The explicit Grafana service and --no-deps prevent Compose from recreating Prometheus during this operation. A host port conflict can be avoided by setting CLOUDPILOT_GRAFANA_PORT to another unused loopback port before configuring Compose.

For rollback run the following with the same four Compose files and private password-file path still in the shell. The Grafana volume is retained.

```powershell
docker compose -f $base -f $app -f $infra -f $grafana stop grafana
docker compose -f $base -f $app -f $infra -f $grafana rm -f grafana
```

Verify all six original Prometheus targets after rollback. Never use down --volumes on the primary monitoring project. Future CloudPilot monitoring views should use authenticated and workspace-scoped backend endpoints. Grafana remains a separate local operator service.

## Validation commands and protected baseline

```powershell
docker pull grafana/grafana:13.3.2
node --check infrastructure/monitoring/grafana/validate.mjs
$env:CLOUDPILOT_RUN_GRAFANA_VALIDATION = '1'
node infrastructure/monitoring/grafana/validate.mjs
git diff --check
```

The validator selects unused loopback ports, creates an isolated Compose project and volumes, and creates a private one-use password. It validates both the base+Grafana and all-overlay Compose configurations. The disposable Grafana uses a disposable self-scraping Prometheus; the validator sends read-only PromQL queries to primary Prometheus for the same panel definitions. No primary workload is generated. The anchored primary historical query verifies that the existing six-series history survives the test.

| Protected service | Identity and StartedAt |
| --- | --- |
| Demo on 53143 | Container f9144585eb87, image 15b896427fd3, 2026-11-27T16:36:43.784631096Z |
| Recovery validation on 63299 | Container 64376e6449f1, image ec6f7b2f9d1a, 2026-11-28T08:30:23.100977192Z |
| PostgreSQL on 5433 | Container f887ca72cb1b, image 5fe8ca7fc662, 2026-11-26T14:42:40.970153667Z |
| Redis on 6379 | Container 3e42c98d87c9, image 02f2cc4882f8, 2026-11-27T11:18:18.685280548Z |
| Prometheus on 9090 | Container 872fdaf97c7d, image aafa9d694e6a, 2026-11-28T19:01:39.027561325Z, volume cloudpilot-monitoring_prometheus_data |
| Frontend on 3000 | PID 8460 |
| API on 8000 and 9464 | PID 26756 |
| Worker metrics on 9465 | PID 19764 |
| Infrastructure collector on 9470–9472 | PID 51440 |

Protected baseline includes full Docker IDs, image IDs, ports, service health, application/worker process times and the root environment hash. The four primary HTTP services and Prometheus readiness returned 200. Primary automatic recovery was false. Primary validation must also confirm the original six scrape targets and unchanged history after isolated cleanup.
