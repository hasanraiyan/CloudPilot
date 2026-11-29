# Phase 5.9.7.A.2 — Isolated PostgreSQL Integration Validation

Real-PostgreSQL validation of the uncommitted Phase 5.9.7.A alert foundation
(schema + migration + integrity hardening). Baseline `601be06`. **No migration
was applied to the primary database; no commit/push; alerting flags remain
disabled; automatic recovery remains disabled.**

## 1. Database isolation evidence

- Dedicated disposable container `cloudpilot-alert-validation-db`
  (`postgres:15`, `--rm`, no named volume), bound to `127.0.0.1:<ephemeral>` only.
- Dedicated test role/database `alertval`; credentials generated at runtime and
  never printed or persisted.
- Process-local `DATABASE_URL` only; root `.env` untouched. Prisma reported
  `Datasource "db": PostgreSQL database "alertval" … at 127.0.0.1:<port>` and the
  integration harness asserted `current_database()='alertval'` before any DDL/DML.
- Container stopped (auto-removed) after the run; no alert volumes created.

## 2. Versions

- PostgreSQL 15.16 (Debian 15.16-1.pgdg13+1).
- Prisma 7.10.1 / @prisma/client 7.10.1 (repository-installed).
- `pg` client for raw-SQL assertions (no Prisma client regeneration; no shared
  build output changed).

## 3. Migration execution results

`npx prisma migrate deploy` applied the complete chain of **17 migrations**
(including `20261129083000_alert_engine_foundation`) to the disposable DB:
“All migrations have been successfully applied.” No reset/destructive command
used; previously applied migrations unchanged.

## 4. Workspace isolation test matrix (all DB-enforced rejections)

| Case | Result |
|---|---|
| Cross-workspace incident→rule | rejected 23514 (trigger) |
| Workspace incident→platform rule | rejected 23514 |
| Platform incident→workspace rule | rejected 23514 |
| Platform incident carrying workspace ids | rejected 23514 |
| Project of another workspace | rejected 23514 |
| Deployment of unrelated project | rejected 23514 |
| Runtime not owned by workspace/deployment | rejected 23514 |
| Project-scoped rule → unrelated project | rejected 23514 |
| Nonexistent project | rejected 23514 |
| Valid control incident | accepted |

Schema verified: 7 alert enums, 3 tables, 7 FKs, 2 triggers, 18 CHECK
constraints, partial unique index with `WHERE state IN ('ACTIVE','ACKNOWLEDGED')`.

**Rule mutation limitation (confirmed):** updating a rule's `scope`/`workspaceId`
is permitted and does **not** re-validate existing incidents (no trigger on
`alert_rules`). Documented as a remaining limitation; unsafe rule mutations must
be guarded in the future rule-management layer (5.9.7.B).

## 5. Concurrent deduplication results

- Concurrent ACTIVE inserts (overlapping txns, independent connections): one
  committed, the other failed **23505** (`ai_unresolved_fingerprint_key`).
- ACKNOWLEDGED incident remains deduplicated: concurrent ACTIVE insert → 23505.
- After RESOLVED, a new incident with the same fingerprint is accepted.
- Different valid fingerprints coexist.
- Failed transaction leaves state unchanged (rollback verified; row count stable).
No exactly-once processing is claimed — only DB-enforced single-unresolved-per-
fingerprint.

## 6. Lifecycle validation results

Valid: ACTIVE→ACKNOWLEDGED, ACTIVE→RESOLVED, ACKNOWLEDGED→RESOLVED (accepted).
Rejected (23514): RESOLVED→ACTIVE, RESOLVED→ACKNOWLEDGED, ACKNOWLEDGED→ACTIVE,
invalid ack timestamp (before firstObservedAt), invalid resolution timestamp,
missing resolution reason, negative runtime generation. Acknowledgement never
implies recovery (separate state + event).

## 7. Actor and resource deletion behavior

- Deleting a user who acknowledged an incident: `acknowledgedBy` → NULL (FK SET
  NULL); incident stays ACKNOWLEDGED with `acknowledgedAt` intact; the
  `alert_events` ACKNOWLEDGED row persists (actorId → NULL). Acknowledgement
  history remains meaningful. No user-deletion failure.

## 8. Event immutability findings

`alert_events` is **mutable at the database level** (an UPDATE of `type`
succeeded). Immutability is **application-level append-only only**, not DB-enforced.
Incident→event is `ON DELETE CASCADE`; actor is `SET NULL`.

## 9. Evaluator correctness findings

- Conflicting duplicate samples (same timestamp, different values) are now
  order-independent: rejected as `UNKNOWN` (previously depended on input order —
  fixed in `evaluate.ts`).
- Identical duplicates dedupe idempotently; repeated/overlapping evaluations no
  longer double count (streaks recomputed per window).
- Out-of-order safe (sorted); excessive gaps break continuity; missing/stale →
  `INSUFFICIENT_DATA`; runtime identity change breaks continuity; CPU > 100%
  compared directly; memory ratio normalized from percentage exactly once.
- Regression tests added (21 unit tests, all pass).

## 10. Actual test counts and failures

- Disposable PostgreSQL integration: **39 pass / 0 fail** (exit 0).
- Alerting unit: **21 pass / 0 fail**.
- Monitoring regression (container-name + historical-isolation): included in the
  61-pass combined run.
- Combined unit+regression: **61 pass / 0 fail**.
- `apps/api` `tsc --noEmit`: clean. `packages/database` `tsc --noEmit`: clean.
  `prisma validate`: valid.

## 11. Files created or modified

- Modified: `packages/database/prisma/schema.prisma` (composite unique on
  AlertRule), `apps/api/src/alerting/evaluate.ts` (order-independent duplicates),
  `apps/api/test/alerting.test.ts` (new regression cases),
  `packages/database/prisma/migrations/20261129083000_alert_engine_foundation/migration.sql`
  (hardened constraints/triggers), `docs/phase-5.9.7-a-alert-engine-foundation.md`.
- Added: `apps/api/test/alerting-postgres.integration.mjs` (this validation
  harness), `docs/phase-5.9.7-a2-postgresql-validation.md`.

## 12. Remaining risks

- Rule scope/ownership mutation does not cascade re-validation to incidents.
- `alert_events` immutability is app-only.
- Resource columns (project/deployment/runtime) have no FK; ownership enforced at
  write time; historical incidents retain identifiers after resource deletion.
- Occurrence count saturates in app at int max.
- No scheduler/API/UI/notifications (out of scope).

## 13. Test environment cleanup status

Disposable container `cloudpilot-alert-validation-db` stopped and auto-removed
(`--rm`); no alert volumes; no other containers/DBs touched; primary DB and
services untouched.

## 14. Git status

On `main` at `601be06`; modified `schema.prisma`; untracked `apps/api/src/alerting/`,
`apps/api/test/alerting.test.ts`, `apps/api/test/alerting-postgres.integration.mjs`,
the migration folder, and the two docs. No commit/push; no `.env`/service/container
changes; alerting flags disabled; auto-recovery disabled.

## 15. Readiness for commit and Phase 5.9.7.B

The alert foundation is validated against real PostgreSQL 15 (schema, isolation,
dedup, lifecycle, bounds, actor deletion). Ready for review/commit and to proceed
to Phase 5.9.7.B (transactional scheduler + rule management + authenticated API)
once approved. The rule-mutation and event-immutability limitations should be
addressed in 5.9.7.B.