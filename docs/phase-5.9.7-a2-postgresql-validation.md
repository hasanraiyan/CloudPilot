# Phase 5.9.7.A.2 — PostgreSQL Validation (disposable)

Status: **PASSED**. No primary database touched. No service/container left
running (the disposable DB is `--rm` and auto-removed). No commit.

## What was validated

The alert engine foundation (5.9.7.A) **and** the 5.9.7.B scheduler-state
migration applied to a real `postgres:15` (15.16) instance, exercised through
`apps/api/test/alerting-postgres.integration.mjs`.

- Migrations: `prisma migrate deploy` applied all 18 migrations, ending with
  `20261129083000_alert_engine_foundation` and
  `20261129090000_alert_scheduler_state` (exit 0).
- Result: **pass=46 fail=0**.

## Harness changes made this phase

1. Deployment fixture INSERT already matched the real schema
   (`environment`,`status`,`triggeredByUserId`; no `name`/`slug`).
2. Event-immutability check updated: the 5.9.7.B migration adds the
   `alert_events_append_only` trigger, so the harness now expects
   `UPDATE`/`DELETE` on `alert_events` to be rejected with `23514` (previously
   it asserted the table was mutable).
3. Added scheduler-state coverage: eval-state defaults (fencing 0, counters 0),
   `aes_scope_workspace_chk` (PLATFORM+workspace → 23514), `aes_target_len_chk`
   (targetKey > 512 → 23514), and the `alert_rules_identity_guard` (identity
   mutation with dependent state → 23514).

## Coverage highlights (all PASS)

- DB identity is PostgreSQL 15.
- Schema objects: enums=7, fks=7, triggers=2, checks=18 (foundation) plus the
  scheduler-state table, its CHECKs, indexes and `aes_rule_fkey`.
- Incident→rule/workspace/project/deployment/runtime ownership (23514 on every
  cross-tenant combination).
- Partial-unique dedup: concurrent ACTIVE (23505), ACK dedup (23505), resolved
  permits a new incident, different fingerprints coexist, rollback leaves no
  state.
- Lifecycle: ACTIVE→ACK/RESOLVED, ACK→RESOLVED, and every illegal transition
  (23514); timestamp/reason bounds (23514); negative generation (23514).
- Actor deletion preserves ACK state + timestamp (`acknowledgedBy` SET NULL).
- `alert_events` append-only at the DB level (type mutation + delete → 23514).
- Scheduler state: defaults, scope CHECK, target-key length CHECK, rule identity
  guard.
- Data bounds: bad fingerprint, occurrence 0, oversized metadata/name, NaN and
  Infinity thresholds (all 23514).

## Reproduce

```
powershell -File C:\Users\asus\AppData\Local\Temp\kilo\alertval-run.ps1
```

The script picks a free port, starts `postgres:15` with a random password,
applies migrations, runs the harness, then stops/removes the container.