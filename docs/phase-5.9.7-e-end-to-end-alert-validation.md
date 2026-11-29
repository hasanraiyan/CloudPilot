# Phase 5.9.7.E — End-to-end alert validation

**Readiness decision — NOT READY.** Validation on 29 November 2026 at
`db40d65a645e9e3797f83a93c9e25a633ee05e05` reproduced defects in the worker's
tick loop, sustained evaluation, and persistence identity checks. Explicit
single-observation controls validated the downstream lifecycle with real
PostgreSQL, the mounted API, and the production frontend build. The controls
are evidence for the downstream path only.

## Isolation

The only disposable container was PostgreSQL 15.16
(`cloudpilot-alert-e-2eea832be9c2`), with a tmpfs database directory,
random credentials, and host mapping `127.0.0.1:55615`. The harness verified
the container's port mapping, database name, role, server version, and
internal port before writes. It applied all 18 repository migrations using
Prisma and also verified the API's Prisma connection identity.

Dedicated loopback processes served the mounted Express API, scheduler
runtime, an HTTP Prometheus-compatible source, and the existing Next.js
production build. An isolated browser proxy forwarded the build's API
requests to the disposable API and refused other destinations. Browser
requests used isolated session cookies and actual API responses. The source
returned controlled vectors, absence, stale timestamps, and errors. None of
these inputs represented a production breach. No Redis instance was needed.
Automatic recovery stayed disabled in the harness.

The disposable processes, browser sessions, container and temporary harness
files were removed. The existing API, worker, and frontend retained listener
PIDs 3020, 4072, and 33540 respectively. Prometheus still reported six targets
up after cleanup. The primary database, root environment, deployment
containers, and effective production flags were left untouched.

## Signal support

Read-only requests to the existing Prometheus instance returned one series
for each of the four registered expressions. Existing service conditions
were left alone. Signal transitions below used the isolated fixture.

| Category | Integration exercised | Result |
| --- | --- | --- |
| `WORKER_UNAVAILABLE` | Worker availability gauge via `min`, mapped to 0 or 1 unavailable | Single-sample opening and recovery passed. Missing scrape data stayed unknown. A gauge value of 0 was a fixture input, not proof of detecting a terminated production worker. |
| `POSTGRESQL_UNAVAILABLE`, `REDIS_UNAVAILABLE` | Job-labeled infrastructure availability gauges, mapped to 0 or 1 unavailable | Single-sample opening and recovery passed. Physical outages of monitored PostgreSQL and Redis were not induced. |
| `MONITORING_DATA_STALE` | Maximum age of infrastructure success timestamps, in seconds | 180 s opened, 90 s stayed in the band, and 30 s resolved the single-sample control. Missing, failed, and out-of-window reads preserved the incident. |
| `CPU_HIGH`, `MEMORY_HIGH` | Identity-safe deployment adapters exist and require a configured collector source and runtime resolver | Unsupported through the current worker runtime. It wires only the platform registry. Reused Prometheus slots cannot establish deployment identity. No controlled CPU or memory breach was run. |
| `DEPLOYMENT_UNHEALTHY`, `CONTAINER_STOPPED`, `RECOVERY_FAILED` | Existing health and recovery data are separate from the alert registry | No registered provider. No incident-generation claim for these categories. |

No runtime path was found that creates alert rules and evaluation targets.
The tests explicitly seeded both tables in disposable PostgreSQL. The
default policy definitions are inactive.

## Reproduced defects

| Finding | Evidence and impact |
| --- | --- |
| Timer runs only one tick | The production runtime executed exactly one round across multiple intervals. `AlertScheduler.start()` leaves its `current` promise set after completion. |
| Sustained policies cannot accumulate the required samples | With manual ticks through the actual scheduler, all four providers received repeated fresh breaches, yet a three-observation rule stayed at a streak of one. Each instant request returns one sample and evaluation recomputes from the samples in that tick. |
| Instant sample timestamp can fall after the evaluation clock | Controlled timestamps after tick start were discarded, including on single-sample rules. The scheduler captures its clock before HTTP collection and the query supplies no explicit Prometheus evaluation time. |
| Competitors can re-evaluate a target before its new due time | Concurrent discoveries sometimes produced five claims for four due targets. Once the first claimant releases its lease, the second claimant can use its older discovery result because the claim update checks lease expiry without rechecking `nextEvaluateAt`. Duplicate incidents were still suppressed in the test. |
| Platform collector can accept a workspace target | A deliberately mismatched workspace target with no runtime ID consumed the platform worker gauge and opened a workspace incident. The HTTP read boundaries remained isolated. |
| Superseded runtime can commit | With separate generation-one and generation-two rows in one deployment, production persistence accepted a decision against the old row after the new row existed. |
| Out-of-order observations can move the watermark backwards | A distinct earlier observation increased the occurrence count and overwrote `lastObservationKey` with an older timestamp in the actual persistence transaction. |

These findings require changes to imported source files. Source changes are
pending review because the existing processes use source watchers.

## Lifecycle, API, and dashboard

Four platform controls and a deliberately mismatched workspace probe
generated incidents through the real scheduler and PostgreSQL. Repeated
ticks kept one incident per unresolved fingerprint. The controlled lifecycle
covered both `ACTIVE → RESOLVED` and `ACTIVE → ACKNOWLEDGED → RESOLVED`.
Each tested transition added one event, and resolution preserved
acknowledgement attribution. An admin acknowledgement repeated by an owner
returned the original actor and timestamp. A resolved incident returned
`409 ALERT_RESOLVED` and remained accessible as history.

The mounted API returned database-backed counts, category-filtered incidents,
two different pages using the server cursor, rule details, and ordered
timelines. Membership, owner/admin acknowledgement, explicit platform access,
grant revocation, cross-workspace denial, matching foreign and absent 404
responses, CSRF, session expiration, and revocation were checked. A disabled
router returned `ALERTS_DISABLED` using real auth middleware and a zero-call
alert transaction guard. The temporary worker log capture did not include
the disposable database password. Broader production log review was outside
this isolated check.

The browser displayed real overview counts and platform bell content.
A deep link opened the generated incident. Confirming acknowledgement in
the UI committed a real event, and reloading the detail after a control
recovery tick displayed the resolved event and original attribution.
The browser displayed disabled and storage-unavailable states and redirected
an expired session to login. Cursor traversal and filter correctness were
confirmed through the real API. Desktop incident-row opening did not
complete in the production-build browser run. Deep links worked, and the
row interaction remains a follow-up. Live browser traversal of multiple
incident pages and background polling duration were not revalidated.

## Resilience and bounds

- Two scheduler instances competed over the same PostgreSQL targets. A
  separate isolated Node worker was actually terminated after it reached a
  held HTTP request. Another owner was denied before lease expiry and could
  take over afterwards with a higher fencing token. A simulated stale writer
  was then rejected by real PostgreSQL-backed persistence.
- An `OPENED` insertion fault rolled back the incident write. The failure
  helper released the lease, applied capped backoff, and parked the target
  after its configured bound. Prometheus HTTP errors take a different path
  through insufficient data and resume at the scheduler cadence.
- Graceful stop waited for a deliberately held HTTP request to finish,
  released the lease, and permitted no further tick in that check.
- Two main test schedulers were configured for two concurrent targets each.
  One active-workload snapshot showed nine database connections. Scheduler
  pools cap at four per instance and the shared Prisma pool caps at ten.
  The API limits concurrent alert requests to four and pages to 100.
  The frontend caps previews at five and uses visible-only 45-second
  alert polling for eligible queries. These code limits and the snapshot
  are not a memory soak, saturation test, or proof of long-run pool stability.
- Prometheus fetches have a five-second timeout, but the alert reader parses
  the response body without an explicit size cap. Identity-safe collector
  request limits were inspected as part of the architecture review. No
  collector stress or shutdown-under-database-stall test was run.

## Commands and results

The temporary scripts ran from the original repository with
`node --import tsx <temporary-directory>/validate.mjs`,
`resilience.mjs`, `identity.mjs`, and `browser.mjs`. The first script ran
`node <repo>/node_modules/prisma/build/index.js migrate deploy` and
`node <repo>/node_modules/prisma/build/index.js validate` from
`packages/database` with the disposable database URL.

| Check | Result |
| --- | --- |
| Main PostgreSQL and API harness | 10 passing checks in its completed run, plus five scheduler/source defect reproductions |
| Focused resilience harness | 5 passing checks, including actual process termination |
| Browser lifecycle database assertions | 1 distinct passing check, confirmed on repeat |
| Persistence identity and ordering harness | 2 further defect reproductions |
| `npm -w @cloudpilot/api run typecheck` and `npm -w @cloudpilot/worker run typecheck` | Passed |
| Prisma validation | Passed |

Early attempts exposed the lease-claim race and a fixture threshold that
could not recover. The temporary fixture was corrected. A second development
frontend was refused by Next.js because the existing dev server held the
lock. Validation used a separate process serving the existing production
build. An initial disabled-browser attempt was blocked by the temporary
router's absent CORS middleware. The corrected harness demonstrated the
disabled response. No historical suite was rerun wholesale, and the frontend
build was reused because source was unchanged.

## Activation prerequisites and retained limits

Fix and retest the timer, sustained sample acquisition and timestamp
contract, due-time lease condition, scope checks, runtime supersession, and
monotonic observation handling. Establish an approved provisioning path for
rules and targets. Wire and validate identity-safe deployment collectors
before enabling those categories. Remove unsupported categories from any
controlled rollout or implement their providers first. Recheck row navigation
on a production build and validate sustained pool use and response bounds.
Apply primary migrations and enable production flags only in a separately
approved rollout.

The first-100 deployment selector, unresolved bell semantics, and nullable
event actor references remain documented limits. The primary alert schema
and flags remain pending a later activation decision.
