# Phase 5.9.5.B — Monitoring Identity & Workspace Authorization

**Original Phase 5.9.5.B audit record.** The slot-only Prometheus path remains blocked. Phase 5.9.5.B.2 adds a separately gated instant-gauge path backed by authenticated collector snapshots. See [the B.2 implementation and validation](phase-5.9.5-b2-trusted-collector-identity.md). Primary activation and public exposure remain gated.

## Assignment and collector authority

The original epoch truncated SHA-256 of the serialized inventory array to 48 bits. Identical input reproduced the epoch after A → B → A, collector restart with identical inventory, same-ID Docker restart, or config replacement and restoration. Array order affected the hash but did not determine the slot. The collector validates explicitly configured slot numbers and rejects duplicate slots and container IDs. It reads configuration once at process startup and retains the validated inventory. A file edit while running changes desired configuration only. Restart activates the inventory read at the next startup and resets the collector's in-memory state. The API's former file source had no way to observe which inventory the collector had loaded.

The collector checks Docker's full ID, image, name, and ownership labels. It reads Docker's `State.StartedAt` for the start gauge and CPU delta continuity. The monitoring resolver formerly used the database runtime's `startedAt`; neither that field nor the slot-labeled start gauge proves when an assignment took effect. The collector exposes no authenticated assignment incarnation or validity boundary. The resolver now requires ownership time from the binding source, and the config-file source returns no bindings.

## Sample provenance and rate windows

The query client preserves Prometheus response tuple timestamps. Instant selectors can carry an older sample value at the instant's evaluation time; range queries do the same at each step. An isolated Prometheus v3.13.5 fixture returned a gauge sampled at 1700000015 with tuple timestamps 1700000045 and 1700000060. The `timestamp(selector)` expression exposed 1700000015 as its value. This identifies the selected stored sample's timestamp, which can still represent a scrape of a retained collector value. The sampler retains the last batch on collection failure and exposes backend-wide last success separately.

The slot-only network counters can span assignment boundaries. A rate's output timestamp has no per-input provenance. The fixture returned a rate at 1700000060 using samples from both sides of an illustrative ownership boundary at 1700000045. The old guard skipped instant rate lookback and computed an independent range window that could differ from the catalog query window. Collector-derived CPU also depends on two observations. Every workspace-scoped deployment query, including instant gauges, ranges and rates, is unavailable before fetch.

## Concurrent changes and authorization

Initial authorization checks membership and the workspace/project/deployment chain, plus the runtime for explicit runtime requests. Previously the post-query check resolved the runtime again against the original scope and compared slot, hash and container ID. It could miss A → B → A, membership revocation, and project or deployment removal unless runtime state also changed. Explicit runtime selection skipped the newer-running-attempt check. The resolver now checks supersession for explicit and implicit requests. The deployment path makes no upstream call and releases no metric data. Any future query path must reauthorize membership and the resource chain after upstream completion and revalidate the same runtime and assignment incarnation before releasing data.

## Targeted verification

The earlier tests injected assignment epochs and supplied source timestamps directly as fake query result tuples. The purported A → B → A test supplied three snapshots to a path that read only two, so it exercised A → B. The audit replaces those assumptions with tests for rejection of real temporary on-disk inventory through replacement and restoration, missing ownership evidence, explicit supersession, and zero upstream calls for slot-only selectors and rates in both query modes. The disposable Prometheus fixture used an isolated container with no scrape targets or host port published.

## Smallest separately approved follow-up

Start with instant gauges. Expose a read-only, authenticated active binding from the collector with a fresh, non-reused incarnation per assignment, collector restart and verified Docker restart. Establish the start boundary using active assignment and verified Docker state. Bind each observation's collection time and incarnation to the metric value itself, and verify that provenance together with post-query authorization and identity before release. Keep historical queries, rates and multi-observation metrics unavailable until their entire input provenance can be verified. Existing slot-only history stays unattributable. This scope can avoid a database migration and requires separate approval for collector changes and rollout.

**PHASE 5.9.5.B SECURITY ACCEPTANCE BLOCKED — ADDITIONAL IDENTITY EVIDENCE REQUIRED.**
