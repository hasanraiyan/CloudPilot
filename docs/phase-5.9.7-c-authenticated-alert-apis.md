# Phase 5.9.7.C — Authenticated alert REST API

The API mounts workspace routes at `/api/v1/alerts` and platform routes at
`/api/v1/alerts/platform`. These paths follow the configured API version.

| Method | Path under either prefix | Success data |
| --- | --- | --- |
| GET | `/overview` | Overview |
| GET | `/incidents` | Page of incidents |
| GET | `/incidents/:id` | Incident |
| GET | `/incidents/:id/events` | Page of events |
| POST | `/incidents/:id/acknowledge` | Acknowledgement |
| GET | `/rules` | Page of rules |
| GET | `/rules/:id` | Rule |

The [frontend contract](phase-5.9.7-d-alerts-frontend-contract.md) defines
the request parameters, JSON fields, HTTP errors, and polling behavior.

## Authorization

| Scope | Reads | Acknowledgement |
| --- | --- | --- |
| Workspace | Valid session and current membership in the session's active workspace | Valid session, current OWNER or ADMIN membership, and CSRF |
| Platform | Valid session and explicit operator grant | Valid session, explicit operator grant, and CSRF |

Platform grants come from the same private file used by platform monitoring
(`PLATFORM_MONITORING_OPERATOR_FILE`). The API rereads the file on each
authorization decision. Workspace roles carry authority only in the active
workspace, which the server takes from the session. Supplied workspace headers
have no effect. SQL scopes reads and writes by both the scope and workspace
identifier. A foreign incident and an unknown incident produce the same 404.
Historical incidents remain accessible by ID and can validate filters for
resources that have since been deleted.

The authenticated route rechecks session and scope before serving data.
Acknowledgement holds shared session and membership row locks where applicable
and rechecks authorization before writing and again before committing. File
grants are checked at those decision points and can change after the final
check independently of PostgreSQL.

## Acknowledgement transaction

The transaction locks the scoped incident row with `FOR UPDATE`. For an active
incident, one SQL statement changes its state to `ACKNOWLEDGED` and appends
one event. PostgreSQL generates the acknowledgement timestamp and the event
uses the same timestamp. An event failure or a denied final authorization rolls
back the write. Concurrent acknowledgements serialize on the incident row.
The second authorized caller receives the original actor and timestamp while
the incident remains acknowledged. A resolved incident returns 409.

The scheduler and API contend on the same row. If resolution commits first,
acknowledgement returns 409. If acknowledgement commits first, resolution
preserves the acknowledgement fields. The scheduler uses the database clock
and bounds `resolvedAt` by the incident's first observation and acknowledgement
timestamps. Its event uses `resolvedAt`, avoiding a stale transaction-start
timestamp if resolution had to wait for the acknowledgement lock.
Acknowledgement records shared incident state only. Recovery, container
operations, and resolution remain independent.

## Feature flags and validation

Both `ALERT_PERSISTENCE_ENABLED` and `ALERT_API_ENABLED` must be true for
alert queries. The disabled response occurs after session authentication and,
for POST, CSRF validation. It performs zero alert-table queries and starts zero
alert transactions. Evaluation and automatic recovery do not gate HTTP access.
All four flags remain at their disabled operating settings.

The mounted Express tests use real session and CSRF middleware and a temporary
operator file, with Prisma mocked. They cover disabled routes, expired and
revoked sessions, workspace membership, platform revocation, scoped lookups,
historical resource filtering, projections, pagination, input validation,
timeline ordering, acknowledgement authorization, repeated requests, modeled
concurrency, rollback, and unavailable storage. The enabled suite plus the
alert API domain and worker regressions passed 55 tests. The standalone
disabled-mode suite passed one test covering all 14 routes.

TypeScript checks passed for the API and worker. After the API watch reload,
readiness on port 8000 reported healthy PostgreSQL and Redis. Both mounted
scopes returned 401 to unauthenticated requests. Prometheus reported all six
targets up with empty scrape errors. Saving the scheduler persistence fix also
triggered the worker source watcher to reload the worker.

Run the mounted tests from the repository root with
`node --import tsx --test apps/api/test/alert-http.test.ts`. Set
`CLOUDPILOT_ALERT_TEST_DISABLED=1` for the disabled run.

## Phase 5.9.7.C.1 PostgreSQL validation

On 29 November 2026, **14 checks passed and zero failed** against PostgreSQL
15.16. The harness verified the dedicated database name, database role, server
version, and ephemeral loopback port before applying all 18 repository
migrations. The test HTTP server exercised the actual mounted Express routes,
session and CSRF middleware, Prisma transaction, and alert SQL. The scheduler
cases invoked the actual `persistDecision` implementation on a separate
PostgreSQL connection.

| Checks | Result |
| --- | --- |
| Workspace and platform overview counts | Exact counts matched seeded rows. |
| Filters and incident cursor pagination | Combined filters and tied timestamp pagination returned the expected rows. Foreign cursor anchors were rejected. |
| Incident detail, timeline and projections | Pages preserved event order and excluded private metadata and fingerprints. |
| Scope isolation | Foreign and absent incidents produced identical responses. Workspace and platform routes enforced scope for reads and mutations. |
| Successful acknowledgement | A platform operator mutation wrote one event with the returned actor and timestamp. |
| Concurrent acknowledgements | A blocked second caller received the first caller's actor and timestamp. Exactly one acknowledgement event committed. |
| Acknowledgement before scheduler resolution | A scheduler transaction opened before acknowledgement waited for the incident lock and then resolved it successfully. |
| Scheduler resolution before acknowledgement | A blocked acknowledgement returned `409 ALERT_RESOLVED` after resolution committed, with zero acknowledgement events. |
| Resolved incident | A separate acknowledgement of an already resolved incident returned the same conflict. |
| Event insertion failure | An injected PostgreSQL error produced a sanitized 503 and rolled back both the state change and event. Retrying after removing the fault succeeded. |
| Preservation during resolution | Resolution preserved the original acknowledgement actor and timestamp. |
| PostgreSQL clock, time zone and timeline | The scheduler ran with `Pacific/Honolulu` as its transaction-local time zone. API timestamps were UTC and the resolution event matched the resolution timestamp. |
| Historical access | After deployment and project deletion, detail and combined historical filters still returned the incident. |
| Event immutability and actor deletion | PostgreSQL rejected event type and metadata updates and event deletion. Deleting the actor nulled the references and preserved the event and acknowledgement timestamp. |

The concurrency tests held transactions at explicit barriers and used
`pg_stat_activity` and `pg_blocking_pids` to confirm lock waits before release.
The first harness setup attempt failed because its fixture SQL did not
explicitly cast a reused state parameter. The temporary harness was corrected.
No application source or migration changes were required in this validation.

The disposable container used a tmpfs data directory and random credentials,
with database settings scoped to the harness process. The container and
temporary harness were removed. The validation harness used only the
disposable database. Existing services were left running throughout C.1.
The event guard protects immutable event fields while permitting actor
reference updates under the existing schema.
