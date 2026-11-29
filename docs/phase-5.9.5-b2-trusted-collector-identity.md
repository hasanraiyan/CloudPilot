# Phase 5.9.5.B.2 — Trusted Collector Identity and Verified Instant Metrics

## Collector authority and atomic observations

The Docker collector validates its inventory once at startup, and the observer holds an immutable copy of that active inventory. Replacing or restoring the file affects the next process. Database runtime timestamps and file timestamps do not establish assignment ownership.

The observer generates cryptographically random UUIDs for the collector instance and each assignment incarnation. A new collector process, a new slot binding, verified Docker restart, invalid observation, or successful observations more than 30 seconds apart require a new assignment incarnation. With startup-only inventory, reassignments take effect in a new process. The source supports eight slots, at most two concurrent Docker reads, and one active snapshot request, with a shared collection deadline.

For a running container, capture Docker inspect, one-shot stats, then Docker inspect again. Both inspections must verify full ID, image, name, ownership labels, start and finish times, running state, restart count, and memory configuration. Stats must match the full ID and their actual Docker collection time must fall between inspections. A stopped container uses the time of its verified inspection. The immutable snapshot couples identity, assignment and process incarnations, collection time, success, and a per-process sequence to the gauge values. Failed slots are omitted and previous values are discarded. The existing periodic Prometheus sampler preserves its original behavior.

## Internal transport and release checks

The collector serves GET `/internal/docker-observations` on its existing loopback Docker metrics listener, `127.0.0.1:9470`. The endpoint requires a dedicated bearer token file set with `CLOUDPILOT_INFRA_OBSERVATION_TOKEN_FILE`. The scrape token cannot authorize observations. The API client accepts only a server-set loopback port, rejects redirects, defaults to a four-second deadline, caps the streamed response at 16 KiB, and allows two concurrent reads per client. It validates the whole bounded snapshot. No caller chooses the destination or slot.

The API checks workspace membership and project/deployment ownership, resolves the current PostgreSQL runtime, and matches the observation against workspace, project, deployment, runtime, attempt, Docker ID and name. It repeats authorization and runtime checks after each of two reads. The second read must retain the same slot, collector and assignment incarnations, and Docker start time, with strictly newer sequence and collection time. Both observations must be no older than ten seconds at release. Only the second observation’s allowlisted value, actual collection time and presentation metadata leave the service. This is verification at the observed Docker and database reads. No cross-system lock spans release.

Supported current gauges:

| Metric | Evidence |
| --- | --- |
| `infra.container_running` | Verified Docker running state |
| `infra.container_memory_bytes` | Verified one-shot stats usage |
| `infra.container_memory_limit_bytes` | Positive configured limit, corroborated by stats when running |
| `infra.container_memory_utilization_ratio` | Usage divided by a positive, corroborated limit from the same observation when usage is within that limit |

Missing values stay missing. Explicitly timed and historical queries, collector-derived CPU, network rates and other derived metrics stay unavailable. Direct observations avoid new Prometheus labels or cardinality, preserve existing scrape paths and Grafana compatibility, and leave old slot-only history unattributable.

## Isolated validation

The opt-in fixture uses disposable network-disabled Docker containers, real Docker ownership labels, and collector processes on ephemeral loopback ports. It exercises actual Docker checks and the production HTTP handler. It checks desired-file edits while a collector is running, process restarts with changed and identical inventory, A → B → A, same-ID Docker restart, immutable snapshots, credential separation, failed collection with recovery, and removal between stats and confirming inspect. API tests separately exercise foreign workspaces, malformed and stale observations, replay and order, membership revocation, deletion and runtime supersession during both reads, disabled monitoring, blocked historical and derived metrics, and transport bounds.

Run from the repository root after building the metrics package:

```powershell
npm run build -w @cloudpilot/metrics
$env:CLOUDPILOT_OBSERVATION_DOCKER_TEST = '1'
node --test packages/infra-metrics/test/observations.live.test.mjs
```

The final run passed 70 API monitoring tests, five collector regression tests, the Docker lifecycle fixture, and the API and metrics package TypeScript checks.

## Protected infrastructure comparison

PostgreSQL, Redis, Prometheus and Grafana retained their container IDs, running states and volumes. The frontend and primary collector retained their listener PIDs. Demo and recovery validation containers retained their original states. The API and worker processes present at baseline were absent at the final check: PID 28480 on 8000 and 9464, and PID 29908 on 9465. The metrics package build rewrote shared dist files and may have affected local watch processes. The cause was not verified. No primary restart was issued, no recovery action was taken, and the root .env was untouched.

## Primary activation and B.3

Primary rollout requires separate approval to provision the dedicated credential, deploy and restart the primary collector, and wire the internal API client. Public API exposure is a separate decision. The instant path requires no migration. Monitoring remains disabled by default and automatic recovery stays disabled.

B.3 can design historical provenance around observations that preserve assignment incarnation and actual collection time. A rate or multi-observation expression must establish ownership of every contributing input, including at data gaps and counter resets. Existing slot-only samples cannot supply that proof.

