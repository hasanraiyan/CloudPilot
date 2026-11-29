# Phase 5.9.7.B — Distributed Alert Scheduler

Status: implemented, unit-tested, typechecked. **Not committed. No migration
applied to the primary database. No alerting flag enabled. No running service
or container touched.**

## Scope

A self-contained distributed scheduler for the alert engine foundation
(5.9.7.A). It discovers due evaluation targets, claims a per-target lease,
collects typed signals, evaluates with the pure domain, and persists the
decision inside one fencing-guarded transaction. It is **inert by default**:
the scheduler does not start unless both `ALERT_PERSISTENCE_ENABLED` and
`ALERT_EVALUATION_ENABLED` are true.

### Why a worker copy of the domain

The running API and worker are under source watchers and `@cloudpilot/alerting`
is not a linked package. To avoid editing watched source (`apps/worker/src/worker.ts`)
or the API graph, the pure alert domain is copied verbatim into
`apps/worker/src/alerting/domain/`. A future activation window can extract both
copies into a shared package. The new scheduler files are **not imported by
`worker.ts`**, so adding them does not restart the running worker.

## Files

Source (`apps/worker/src/alerting/`):
- `domain/contracts.ts`, `domain/validate.ts`, `domain/evaluate.ts`,
  `domain/fingerprint.ts`, `domain/lifecycle.ts`, `domain/policies.ts`,
  `domain/index.ts` — pure domain (parity with `apps/api/src/alerting`).
- `config.ts` — self-contained env config (zod), all flags default off.
- `db.ts` — `SqlClient`/`withTransaction`/`errorCode` abstraction.
- `target-key.ts` — deterministic, bounded (`<=512`) target key.
- `leases.ts` — `findDueTargets`, `claimLease`, `renewLease`, `releaseLease`,
  `recordFailure` (DB-clock, atomic conditional UPDATE, fencing increment).
- `persistence.ts` — `persistDecision` (rule revalidation, lease/fencing
  revalidation, idempotent incident upsert, append-only events, state advance).
- `adapters.ts` — typed signal collectors (CPU %, memory ratio); missing never 0.
- `observability.ts` — monotonic counters + logger interface.
- `scheduler.ts` — `AlertScheduler` (no-overlap tick, bounded concurrency,
  capped backoff, graceful drain).
- `index.ts` — public surface.

Schema / migration:
- `packages/database/prisma/schema.prisma` — `AlertEvaluationState` model +
  `AlertRule.evaluationStates` relation.
- `packages/database/prisma/migrations/20261129090000_alert_scheduler_state/migration.sql`
  — additive table, CHECKs, indexes, `aes_rule_fkey`, and two DB-enforced
  integrity triggers (`alert_rules_identity_guard`, `alert_events_append_only`).

Tests (`apps/worker/test/alerting/`):
- `fake-db.ts` — in-memory `SqlClient` simulating the exact statements.
- `domain.test.ts`, `adapters.test.ts`, `persistence.test.ts`, `scheduler.test.ts`.

## Design guarantees

- **Disabled by default.** `config.enabled = persistence && evaluation`.
- **Single owner per target.** Atomic `claimLease` conditional UPDATE; live lease
  makes concurrent replicas skip.
- **Fencing.** `fencingToken` increments on every claim; persistence revalidates
  owner + token + fencing and rolls back (StaleLeaseError) on mismatch.
- **Idempotent incidents.** OPEN/UPDATE upsert the unresolved incident (partial
  unique index + `23505` retry); OPENED emitted only on create, RESOLVED only on
  transition — retries never duplicate events.
- **No external I/O in a transaction.** Signals are collected before the single
  write transaction opens.
- **Missing never zero.** Unavailable/uncomputable signals yield no observations
  and `INSUFFICIENT_DATA`, never a fabricated zero; incidents never resolve on
  missing data.
- **Backoff.** Failures release the lease and schedule capped exponential retry.
- **No overlap.** A tick in flight makes the next return `busy`; `stop()` drains.

## Validation

- `apps/worker`: `tsc --noEmit` clean; `npm test` 93/93 pass (20 new).
- `packages/database`: `prisma validate` valid; `tsc --noEmit` clean.
- `apps/api`: `tsc --noEmit` clean (schema addition is non-breaking).
- Disposable PostgreSQL 15: all 18 migrations apply; integration harness
  pass=46 fail=0, including the scheduler-state table, append-only events and
  rule identity guard (see `docs/phase-5.9.7-a2-postgresql-validation.md`).

## Not done (intentionally)

- No commit/push, branch, or tag.
- No `ALERT_*` / `AUTO_RECOVERY_ENABLED` flag changed; scheduler stays inert.

## Phase 5.9.7.B.1 — Shared domain + production wiring

- **Shared domain:** new `packages/alerting` (`@cloudpilot/alerting`) is the single
  pure implementation (contracts/validate/evaluate/fingerprint/lifecycle/policies).
  `apps/api/src/alerting/*` and `apps/worker/src/alerting/domain/*` are now thin
  compatibility re-exports; no logic is duplicated.
- **DB adapter:** `apps/worker/src/alerting/pg-client.ts` — `PgSqlClient` (pool)
  and `PgTransactionRunner` (pins one client per transaction). The scheduler now
  takes a `TransactionRunner` so BEGIN/COMMIT stay on one session.
- **Stores:** `stores.ts` — `PrismaRuleStore`/`PrismaIncidentStore` (parameterised
  raw SQL; `windowSeconds→windowMs` at the boundary).
- **Signal providers:** `prometheus-source.ts` retrieves trusted platform data
  from Prometheus (freshness, worker/postgres/redis availability). Deployment
  CPU/memory are intentionally unregistered (container metrics are slot-labelled
  only — 5.9.5.B), so those targets stay INSUFFICIENT_DATA, never zero.
- **Runtime + lifecycle:** `runtime.ts` assembles config/pool/stores/registry and
  returns null when disabled (no pool, no alert-table access). `worker.ts` starts
  it after metrics and drains it in the shutdown background-maintenance step.
  Metrics register on the existing worker prom registry.
- **Controlled restart:** worker dev tree was stopped before editing `worker.ts`
  and restarted after; API/web/containers untouched.
- **Validation:** worker `tsc` clean, `npm test` 93/93; api `tsc` clean; worker
  restarted to "startup completed" with the scheduler inert (disabled).
- Still no commit/push, no primary migration, no flag activation.

## Phase 5.9.7.B.2 — Distributed correctness validation (real PostgreSQL)

Status: implemented, unit-tested, typechecked, and validated against a disposable
PostgreSQL 15. **No commit/push. No primary migration. No flag enabled. No
primary service or container touched.**

### What was added

- `apps/worker/src/alerting/deployment-signals.ts` — trusted deployment signal
  providers (memory ratio from a fresh trusted observation; CPU % from trusted
  history deltas) that fail closed (`available:false`, zero observations) on
  missing/stale/conflicting/superseded data — never a fabricated zero. Includes
  `DbRuntimeResolver` (highest-attempt runtime for a workspace/project/deployment
  scope) and `createDeploymentRegistryFromDb` (empty registry when no collector
  is configured, so deployment targets stay `INSUFFICIENT_DATA`).
- `CollectInput` now carries the target `scope`; `AlertScheduler.collect` passes
  the evaluation target's workspace/project/deployment so deployment collectors
  can resolve the runtime (the earlier empty-string placeholder is gone).
- `apps/worker/test/alerting/distributed-pg.ts` — 16-scenario real-PG harness
  that runs the **actual** scheduler, `PgTransactionRunner`, leases and
  persistence. Deterministic in-process signal providers supply evaluation
  inputs (clearly not live signal integration). Asserts the disposable DB
  identity before any write and truncates between scenarios for isolation.
- `C:\Users\asus\AppData\Local\Temp\kilo\alert-b2-run.ps1` — disposable runner:
  unique container name, ephemeral loopback port, random credentials, asserts
  `VALIDATION_DB`, applies repo migrations **only there**, runs the harness, then
  removes the container.

### Real bugs found and fixed by real-PG validation

1. **`recordFailure` placeholder off-by-one** (`leases.ts`): the SQL used
   `$3/$4/$5` for base/cap/maxAttempts while the parameter list is
   `…leaseToken, baseMs, capMs, maxAttempts` (`$4/$5/$6`). Postgres cast the
   lease token (uuid) to bigint. Fixed to `$4/$5/$6`.
2. **Timezone-less lease columns** (`20261129090000_alert_scheduler_state`):
   `nextEvaluateAt`/`leaseExpiresAt`/etc. were `TIMESTAMP(3)` (no tz) while the
   code writes `now()` (timestamptz). Under a non-UTC session the lease landed
   hours in the past, so every fresh claim was rejected as stale. Changed the
   scheduler-state time columns to `TIMESTAMPTZ(3)`. The migration is still not
   applied to the primary database.

### Validation results

- `apps/worker`: `tsc --noEmit` clean; alerting suite **30/30** pass
  (domain, adapters, persistence, scheduler, deployment-signals).
- Disposable PostgreSQL 15 (15.16), unique container, ephemeral loopback port:
  all 18 migrations apply; `distributed-pg.ts` **pass=16 fail=0**:
  1 competing claim, 2 holder-only commit, 3 expired takeover, 4 stale-worker
  rejection, 5 observation dedup, 6 concurrent no-duplicate, 7 atomic stale
  rollback, 8 crash/lease-expiry recovery, 9 rule disablement, 10 missing-data
  no-resolve, 11 bounded retry park (~24h), 12 disabled zero-queries, 13
  append-only events (`23514`), 14 workspace/platform isolation (`23514`),
  15 ownership-change no-write, 16 graceful shutdown drain.
- Primary DB, root `.env`, API/web/frontend, and protected containers untouched;
  worker dev tree was stopped for the edit window and restarted after (scheduler
  inert, all `ALERT_*` flags off).