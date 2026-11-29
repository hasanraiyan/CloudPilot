# Phase 5.9.5.C — Authenticated Deployment Monitoring APIs

All routes are read-only GETs under `/api/v1/projects/:projectId/deployments/:deploymentId/monitoring`. Responses use the existing success/error envelope and `Cache-Control: private, no-store`.

| Route | Query | Successful data |
| --- | --- | --- |
| `/overview` | None | Current availability, latest verified observation time or null, freshness threshold, current and historical metric descriptors, and history limits and opt-in status |
| `/current` | Required `metric` | One selected current metric as `{status, metric, unit, segments}`. An available metric has one observation. |
| `/history` | Required `metric`, `startMs`, `endMs` | One selected historical metric using the same metric envelope. Each segment contains `points` with `timestampMs` and a numeric or null `value`. |

IDs are UUIDs. Range bounds are positive 13-digit Unix milliseconds, inclusive, ordered, and at most 20 minutes apart. The end cannot be in the future. Cadence is ten seconds and clients cannot supply a step. The collector client caps history at 120 records and 96 KiB. The response schema also caps total points at 120. Series segments preserve gaps and incarnation changes. A null point represents an unavailable measurement or delta. A successful `empty` response has no usable values, and its segments may preserve null points.

## Metrics

| Metric ID | Unit | Current | History |
| --- | --- | --- | --- |
| `infra.container_running` | Count, 0 or 1 | Yes | Yes |
| `infra.container_memory_bytes` | Bytes | Yes | Yes |
| `infra.container_memory_limit_bytes` | Bytes, when verified | Yes | Yes |
| `infra.container_memory_utilization_ratio` | Ratio | Yes | Yes |
| `infra.container_cpu_ratio` | Percentage of one logical core | No | Yes |

CPU can exceed 100% and is only calculated between compatible consecutive observations. Collector and runtime incarnation boundaries remain enforced by the historical service. Network rates return explicit unsupported errors before upstream access. Collector history is process-local and lost on restart. There is no tenant access to legacy slot-only Prometheus measurements.

## Authentication and release

Production uses the existing session-cookie middleware. The active workspace comes from a valid, unrevoked database session for the authenticated user. The route accepts only project and deployment IDs from the path and presentational query parameters. The monitoring service checks workspace membership, project and deployment ownership, and the latest eligible runtime. It revalidates authorization and runtime following collector retrieval. Current data also requires two compatible fresh observations. The route checks the active session workspace again before release. Response projection exposes only metric descriptors, timestamps, values and public statuses. Collector errors are normalized and secret paths and identities are excluded.

Current observations must be no older than ten seconds. The overview probes verified running state to report current availability and makes no assertion about the existence of historical samples. Its history flag describes API opt-in.

| HTTP | Code | Meaning |
| --- | --- | --- |
| 401 | `UNAUTHORIZED` | Valid session required |
| 404 | `NOT_FOUND` | Uniform response for invalid or inaccessible resource coordinates, missing active workspace, or loss of authorization |
| 404 | `MONITORING_RUNTIME_MISSING` | No eligible current runtime after authorization |
| 400 | `VALIDATION_ERROR` | Malformed or out-of-bounds query |
| 400 | `UNSUPPORTED_METRIC`, `UNSUPPORTED_HISTORICAL_METRIC` | Selection outside the route allowlist |
| 503 | `MONITORING_DISABLED` | Applicable feature flag is off |
| 503 | `MONITORING_UNAVAILABLE`, `MONITORING_STALE` | Collector evidence unavailable or expired |

Overview reports authorized missing-runtime, stale and unavailable states through its explicit availability field. Monitoring work has a ten-second response deadline after session authentication with four admitted operations per router. The collector client has its existing read timeout and concurrency cap. Endpoints perform read-only session and authorization lookups.

## Validation and activation

The isolated HTTP fixture uses an ephemeral loopback listener, an injected session boundary and in-memory authorization/runtime fixtures. It exercises the production router, deployment service, actual collector-response parser and synthetic transport. Coverage includes unauthenticated requests, workspace isolation and missing resources, revoked access, supersession, current and historical responses, disabled and stale states, malformed ranges, no collector access on unsupported requests, and presentation-field projection. The earlier B.2/B.3 fixtures established actual Docker provenance in isolation. Phase C does not contact the primary API, database or collector for validation.

API TypeScript validation and all 80 monitoring tests passed. The final protected check found that the API listener on ports 8000 and 9464 changed from PID 21936 to PID 5916. The reason was not verified. Validation stopped at that comparison. The other checked listener PIDs, container IDs and states, and existing volumes matched baseline. No shared dist files were rebuilt. Monitoring remains disabled by default through `MONITORING_API_ENABLED`. History additionally requires `MONITORING_HISTORY_ENABLED`. Primary collector activation requires separate approval and a dedicated observation bearer token file via `CLOUDPILOT_INFRA_OBSERVATION_TOKEN_FILE`. Collector history also requires `CLOUDPILOT_INFRA_HISTORY_ENABLED` on the collector. Rollout and exposure must be approved separately. Automatic recovery remains disabled.

## Post-validation environment review

The API listener changed from PID 21936 to 5916.
The parent Node process predates the original API startup.
A development watcher restart is plausible, but the exact cause remains unverified.
All expected service ports are listening and all six Prometheus targets are UP.
The isolated implementation is accepted with this documented environment discrepancy.
Primary monitoring activation remains pending.
