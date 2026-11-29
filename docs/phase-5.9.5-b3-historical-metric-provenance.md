# Phase 5.9.5.B.3 â€” Secure Historical Metric Provenance

## Accepted MVP scope

**PHASE 5.9.5.B.3 PASSED WITH LIMITED SCOPE — CPU, MEMORY AND RUNNING-STATE HISTORY VALIDATED IN ISOLATION**

- Current gauges include container running status, memory usage, configured memory limit, and memory utilization.
- History includes running state, memory usage, configured memory limit when verified, memory utilization, and CPU utilization.
- Network receive and transmit rates and durable historical storage are deferred. Collector history is temporary and is lost on restart.

## Storage choice

The opt-in Docker history observer takes a verified snapshot every ten seconds. It uses the B.2 Docker observer with one additional field, the cumulative container CPU counter. It runs independently of the on-demand instant observer, so periodic sampling cannot make an instant request busy through the observerâ€™s in-flight guard. Both use the same validated startup inventory. Each source instance has its own collector incarnation. An observer instance never changes its inventory.

| Option | Isolation and durability | Cost and recovery |
| --- | --- | --- |
| Bounded collector memory | Identity travels with every sample. Restart clears all history. | Constant-size store and short local scans. No migration, new backend, or Prometheus cardinality increase. Recovery starts empty. |
| Durable identity-bound time series | Can preserve identity and history across restarts with a storage schema and retention policy. | Indexed reads can support longer windows. Requires storage operations, durability, failure recovery and an approved schema or backend. |
| Prometheus identity-bound series | Could retain new authenticated samples if provenance were represented per series. Existing slot-only samples cannot be recovered. | Incarnation labels create series churn. Requires a separate cardinality, retention and scrape-provenance design. |

The collector caps storage at eight slots and 120 observations per slot (960 records). Queries see at most the last 20 minutes and 120 records for one runtime. An expired row becomes unreadable immediately and is physically evicted on the next accepted append for that slot. Memory is bounded by the record and field caps plus one observer batch and serialized HTTP responses. JavaScript heap overhead was not benchmarked. The collector allows one active periodic fetch and at most two Docker reads in parallel. The API client shares a two-request concurrency limit across instant and history, defaults to a four-second deadline, rejects redirects, and caps history at 96 KiB on both HTTP ends. Query range is bounded to 20 minutes and accepts the ten-second native cadence only. Returned timestamps are actual collection times.

## Provenance and query rules

Each record binds the verified workspace, project, deployment, runtime ID and attempt, collector and assignment incarnation, Docker container ID, name and exact StartedAt string, sequence, actual collection time, and successful values. Docker verifies identity around the stats read. Only successful observations enter the store. The collector rejects duplicate and out-of-order rows. Runtime-specific reads retain assignment boundaries, and the API validates the complete bounded payload against the currently authorized runtime. Slot-only Prometheus history is never used.

Authorization occurs before the request and again after it. Both runtime reads resolve the latest deployment attempt, and an explicitly requested runtime must match it. A deleted or superseded runtime stays unavailable. The HTTP route is on the existing loopback listener and uses the dedicated observation credential. The caller cannot select a collector slot, send PromQL, or receive Docker identifiers or incarnation tokens.

Running state, memory usage, configured memory limit, and same-observation memory utilization use B.2 verification. Unavailable values are null. Empty intervals and epoch changes break series segments so graphs need not connect across those boundaries. Missing observations are represented by the segment gaps. No resampling or zero filling occurs.

CPU utilization is expressed as a percentage of one logical core. Divide the difference in cumulative Docker CPU nanoseconds by elapsed actual collection nanoseconds and multiply by 100. Parallel work can exceed 100%. This is independent of available cores or configured quota. Both records must share runtime, Docker ID and StartedAt, collector and assignment incarnations, and belong to consecutive sequences with elapsed time greater than zero and at most 15 seconds. Missing counters, counter decreases, and boundary points yield null.

Both network metric IDs, `infra.container_network_receive_rate` and `infra.container_network_transmit_rate`, are excluded from the internal deployment service's current and historical allowlists. For an authorized caller, a current query returns `unavailable`; a range or explicitly timed query returns `unsupported_historical`. Both branches stop before any upstream read and return no series. The legacy internal Prometheus catalog is not used to retrieve tenant metrics. The deferral leaves the authorization, sample identity, CPU and memory checks unchanged.

Future network support requires trustworthy interface incarnation evidence alongside each cumulative counter. Docker interface names can be reused after replacement, and replacement counters can exceed their predecessor's values before the next observation. Matching names and increasing counters therefore cannot prove continuity.

## Isolated validation and rollout

Existing validation passed 75 API monitoring tests, six collector tests, API and metrics TypeScript checks, and the isolated Docker lifecycle fixture. Scoped acceptance reviewed the existing paths and evidence without changing runtime code or rerunning the suites.

The Docker fixture runs disposable network-disabled containers and ephemeral loopback collectors. It checks A â†’ B â†’ A, collector and same-ID container restart, config replacement while a collector is running, and container removal during stats collection. The historical route is exercised using the TypeScript metrics server directly through tsx, with the real observation producer and API observation client. It verifies runtime-scoped reads, rejection of the scrape bearer, preserved restart boundaries in stored samples, usable real CPU counters, and no appended row after removal. API tests cover the CPU formula, gaps, resets and epoch boundaries, malformed and foreign rows, authorization changes, and transport limits. The collector regression tests include storage caps and ordering.

The API, worker, frontend, collector and infrastructure ports retained their listener PIDs. Protected container IDs, states and persistent volumes matched the baseline. No shared build artifacts were rebuilt, no primary endpoints were activated, and no primary services were restarted or reconfigured.

The collector history route requires the existing dedicated observation token configuration and `CLOUDPILOT_INFRA_HISTORY_ENABLED=true`. The API additionally requires internal historical opt-in alongside the existing monitoring flag. Primary deployment and collector activation require approval. Monitoring and recovery remain disabled, and no migrations or public routes were introduced. The accepted subset is ready for gated internal deployment monitoring API implementation. Primary collector activation and public API exposure each require separate approval. Durable retention remains deferred and would require an approved storage design.
