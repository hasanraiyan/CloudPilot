# Phase 5.9.7.A — Alert Engine Architecture & Database Schema

Status: foundation implemented and unit-verified. **No migration applied**, **no
flags enabled**, **no scheduler/API/UI/notifications** (out of scope). Baseline
commit `601be06`.

## 1. Architecture overview

The alert foundation is split into a pure, deterministic domain and a durable
PostgreSQL schema:

- **Pure domain** (`apps/api/src/alerting/`) — contracts, lifecycle, fingerprint,
  evaluator, default policies, feature flags. No I/O, no clock, no Docker, no
  PromQL. The evaluator is a side-effect-free state machine that returns a typed
  decision plus the next persisted state so a future distributed scheduler can
  store it atomically.
- **Persistence** (`packages/database/prisma`) — `AlertRule`, `AlertIncident`,
  `AlertEvent` with workspace isolation and a PostgreSQL-level deduplication
  guarantee.

This reuses existing conventions (Prisma naming/relations, zod feature-flag
config mirroring the monitoring config, workspace/operator authorization
boundaries) and introduces no competing architecture.

## 2. Files created and modified

Created:
- `apps/api/src/alerting/contracts.ts`
- `apps/api/src/alerting/lifecycle.ts`
- `apps/api/src/alerting/fingerprint.ts`
- `apps/api/src/alerting/evaluate.ts`
- `apps/api/src/alerting/policies.ts`
- `apps/api/src/alerting/config.ts`
- `apps/api/src/alerting/index.ts`
- `apps/api/test/alerting.test.ts`
- `packages/database/prisma/migrations/20261129083000_alert_engine_foundation/migration.sql`
- `docs/phase-5.9.7-a-alert-engine-foundation.md`

Modified:
- `packages/database/prisma/schema.prisma` (added enums, three models, and
  relation fields on `User` and `Workspace`; no existing model altered).

## 3. Prisma schema changes

Enums: `AlertCategory`, `AlertSeverity`, `AlertState`, `AlertScope`,
`AlertComparison`, `AlertMetricUnit`, `AlertEventType`.

Models:
- **AlertRule** — typed policy: category, scope (`PLATFORM`/`WORKSPACE`),
  optional `workspaceId`/`projectId`, severity, `unit`, optional
  `comparison`/`threshold`/`thresholdUnit`/`recoveryThreshold`,
  `windowSeconds`, `requiredObservations`, `recoveryObservations`,
  `enabled` (default false), timestamps. Indexed by scope/enabled, workspace,
  project.
- **AlertIncident** — durable occurrence: `ruleId`, `fingerprint`, scope and
  ownership (workspace/project/deployment/runtime/generation), severity, `state`,
  `occurrenceCount`, `latestValue`/`latestUnit`, first/last observed,
  acknowledgement (timestamp+actor), resolution (timestamp+reason), bounded
  `metadata` JSON. Indexed for active/scope/severity/time, workspace+state,
  rule+state, fingerprint.
- **AlertEvent** — append-only lifecycle history (OPENED/ACKNOWLEDGED/RESOLVED/
  UPDATED) with actor and sanitized metadata, `onDelete: Cascade` from incident.

Relationships: `AlertRule.workspace → Workspace (Restrict)`,
`AlertIncident.workspace → Workspace (Restrict)`,
`AlertIncident.acknowledgedByUser → User (SetNull)`,
`AlertEvent.incident → AlertIncident (Cascade)`,
`AlertEvent.actor → User (SetNull)`.

**Deviation (documented):** project/deployment/runtime are stored as plain UUID
columns without foreign keys. Platform incidents have a null `workspaceId`, and
composite FKs to project/deployment/runtime would not be null-safe across the
platform/workspace split. Workspace isolation is enforced by `workspaceId` plus
the existing authorization layer; a future phase may add scoped FKs if needed.
`prisma validate` passes. The generated client was intentionally **not**
regenerated to avoid rewriting shared build output used by the running primary
API.

## 4. Migration SQL summary

`20261129083000_alert_engine_foundation/migration.sql` (wrapped in
`BEGIN; … COMMIT;`, **not applied**):
- `CREATE TYPE` for all alert enums.
- `CREATE TABLE` for the three models with columns matching the schema.
- Check constraints: scope/workspace consistency
  (`PLATFORM ⇒ workspaceId NULL`, `WORKSPACE ⇒ workspaceId NOT NULL`), bounded
  `windowSeconds`/`observations`/`threshold`, and acknowledgement/resolution
  field consistency (`ACKNOWLEDGED ⇒ acknowledgedAt+By`, `RESOLVED ⇒
  resolvedAt`, `lastObservedAt ≥ firstObservedAt`).
- Indexes matching the schema plus the deduplication index.
- **Partial unique index** `ai_unresolved_fingerprint_key ON alert_incidents
  (fingerprint) WHERE state IN ('ACTIVE','ACKNOWLEDGED')` — at most one
  unresolved incident per fingerprint, while resolved rows are retained and a
  later incident may reuse the fingerprint.
- Foreign keys with the deletion behavior above.

Not executed or validated against a live PostgreSQL instance (no approved
database); apply only after review.

## 5. Alert lifecycle

States `ACTIVE → ACKNOWLEDGED → RESOLVED` (and `ACTIVE → RESOLVED`). Explicit
`canTransition`/`assertTransition`; invalid transitions throw
`InvalidAlertTransition`. **Acknowledging never implies recovery** — resolution
is a separate, evaluator-driven transition. `RESOLVED` is terminal; a new
incident is created for a subsequent breach.

## 6. Evaluation state machine

`evaluate(input)` is pure and returns `{ decision, state }`. Decisions:
`NO_CHANGE`, `PENDING`, `OPEN`, `UPDATE`, `RESOLVE`, `INSUFFICIENT_DATA`,
`UNKNOWN`.

Guarantees:
- Missing (`null`), stale (out-of-window), future, unauthorized or unavailable
  data is never treated as zero and never resolves an incident
  (`INSUFFICIENT_DATA`).
- Non-finite values/timestamps and invalid thresholds/windows → `UNKNOWN`.
- Observations are deduplicated by timestamp (later wins) and sorted, so
  duplicates/out-of-order samples never count twice.
- Continuity breaks across runtime identity changes (`identityKey`).
- Sustained breach via `requiredObservations`; recovery via
  `recoveryObservations` plus `recoveryThreshold` hysteresis (a band where the
  incident holds rather than flapping).
- Units are explicit. CPU (`percentage`) may exceed 100%. Memory (`ratio`) with
  a percentage `thresholdUnit` is normalized to a ratio exactly once.
- No PromQL, Docker or recovery actions.

`EvaluationState` (streaks, last observation/value, identity binding) is
plain-data and safe for a distributed scheduler to persist and update.

## 7. Deduplication and concurrency

`alertFingerprint(parts)` is a deterministic SHA-256 over the canonical
rule/scope/workspace/project/deployment/runtime/generation/signal tuple
(invalid parts → null). Concurrent workers converge on one fingerprint; the
PostgreSQL partial unique index is the authoritative guard (not Redis/process
state). Acknowledged incidents remain deduplicated; a resolved incident may be
followed by a new one. Phase 5.9.7.B will wrap incident open/ack/resolve and the
matching `AlertEvent` insert in a single transaction (insert incident
`ON CONFLICT`/catch unique violation → append event), documented here as the
concurrency strategy.

## 8. Metric units and thresholds

Default policies (`policies.ts`, all `enabled: false`) propose CPU 80/95%,
memory 80/95% (ratio, percentage threshold normalized once), sustained unhealthy
deployment, verified unexpected container stop, worker/PostgreSQL/Redis
availability, monitoring staleness, and recovery failure. Windows use ~30s
sustained breach (3 samples at ~10s cadence) with equal recovery counts and
hysteresis; these are proposed defaults, not universally safe. Intentionally
stopped containers and superseded deployments must not open incidents (handled by
the future evaluator wiring using verified identity/lifecycle). Verified service
failure is distinguished from failure to observe the service via
`INSUFFICIENT_DATA`.

## 9. Security boundaries

Platform alert access must reuse explicit operator authorization; workspace
membership grants no platform access. Future acknowledgement will require
appropriate role + CSRF. No secrets/env values/credentials/raw Docker payloads
are stored; `metadata` is bounded/sanitized; no arbitrary executable expressions;
no high-cardinality labels. No external notifications or automatic remediation
in this phase.

## 10. Feature flags

`loadAlertConfig` (zod, disabled by default):
- `ALERT_PERSISTENCE_ENABLED=false` — may read/write alert tables.
- `ALERT_EVALUATION_ENABLED=false` — scheduler may evaluate (depends on persistence).
- `ALERT_API_ENABLED=false` — authenticated alert routes may be served.

Not set in the running services or root `.env`.

## 11. Migration safety

Additive only: new enums/tables/indexes; no destructive or unrelated changes; no
existing column altered. Not applied to the primary database.

## 12. Known limitations

- Migration SQL is authored but not executed/validated against PostgreSQL.
- Generated Prisma client not regenerated (intentional).
- Project/deployment/runtime lack FKs (documented deviation).
- No scheduler, API, UI, notifications, or auto-remediation (by design).
- Monitoring polish items (tooltip, rounding, startup build) remain tracked
  separately.

## 13. Remaining work for Phase 5.9.7.B

Distributed scheduler with transactional open/ack/resolve + event append,
persisted evaluation state, rule management, authenticated alert API with
operator/role + CSRF enforcement, and activation behind the feature flags.

---

# Integrity hardening (Phase 5.9.7.A.1)

This section records the review hardening of the uncommitted 5.9.7.A work. The
migration and schema were updated in place (no follow-up migration); previously
applied migrations were not touched. **No migration has been applied to any
database.**

## A.1 Defects found and fixes

1. **Cross-workspace rule reference (app-only, now DB-enforced).** Incidents
   could reference a rule of another workspace/scope. Fixed with a composite
   foreign key `ai_rule_ws_fkey (ruleId, workspaceId) → alert_rules(id,
   workspaceId)` plus a single-column `ai_rule_fkey` for existence, and a
   `BEFORE INSERT OR UPDATE` trigger that enforces scope equality and, for
   workspace incidents, that the rule workspace matches.
2. **Nullable composite FK gap for platform incidents.** PostgreSQL MATCH SIMPLE
   skips a composite FK when any column is NULL, so platform incidents
   (`workspaceId NULL`) would bypass `ai_rule_ws_fkey`. The consistency trigger
   explicitly handles the platform case (rule must exist, scope must match, no
   workspace-owned identifiers) so isolation is DB-enforced, not app-only.
3. **Resource ownership not DB-enforced.** Project/deployment/runtime columns
   had no ownership guarantee. The trigger now verifies, at write time, that each
   present `projectId`/`deploymentId`/`runtimeInstanceId` exists and is owned by
   the incident workspace; project-scoped rules cannot produce incidents for
   unrelated projects; platform incidents must carry none of these.
4. **Acknowledgement actor vs `ON DELETE SET NULL` conflict.** Resolved by
   keeping `acknowledgedBy ON DELETE SET NULL` (matches the `AuditLog` actor
   convention) and requiring only `acknowledgedAt` (not `acknowledgedBy`) for
   ACKNOWLEDGED. The actor is mandatory at acknowledgement time (application +
   immutable `alert_events` row); if the user is later deleted the incident
   remains ACKNOWLEDGED with its timestamp and the event log preserves the
   acknowledgement evidence. No accidental user-deletion failure.
5. **Lifecycle integrity gaps.** Added CHECK constraints: ACTIVE has no
   resolution/ack timestamps; ACKNOWLEDGED has `acknowledgedAt` and no
   `resolvedAt`; RESOLVED has `resolvedAt` + non-empty `resolutionReason`;
   chronology (`lastObservedAt ≥ firstObservedAt`, `resolvedAt ≥
   acknowledgedAt ≥ firstObservedAt`); `runtimeGeneration ≥ 0`. A
   `BEFORE UPDATE` trigger rejects invalid transitions (RESOLVED terminal,
   acknowledge only from ACTIVE, resolve only from ACTIVE/ACKNOWLEDGED).
6. **Unbounded data.** CHECK constraints bound name (1–200), description
   (≤1000), observations (1–10000), occurrenceCount (1–2147483647, app
   saturates on overflow), fingerprint (`^[0-9a-f]{64}$`), resolutionReason
   (≤1000), metadata (≤16 KiB), finite thresholds/limits, and latestValue
   magnitude. Application validation (`validateRulePolicy`) enforces the same
   bounds plus category/unit compatibility and recovery-hysteresis direction.
7. **Evaluator double counting across calls (defect).** Streaks were seeded from
   the previous state and then incremented by the current window, so repeated or
   overlapping calls double-counted the same observation. Fixed: streaks are now
   recomputed from the current window only (idempotent across calls); `previous`
   informs only the persisted identity binding. Added excessive-gap continuity
   breaks. Regression tests added for idempotency, conflicting duplicates
   (later value wins), and gap breaks.

## A.2 Database-enforced vs application-only guarantees

Database-enforced (source-reviewed SQL; **not yet verified against a live
PostgreSQL instance**): scope/workspace consistency, rule existence and
workspace match, resource ownership at write time, platform/workspace identifier
separation, lifecycle CHECK constraints and transition trigger, bounded
data/CHECK constraints, fingerprint format, deduplication partial unique index,
referential deletion behavior.

Application-only (until 5.9.7.B wires persistence): fingerprint derivation
(server-side, never caller-supplied), category/unit + hysteresis policy
validation, evaluator decisions, and the transactional open/ack/resolve + event
append strategy.

## A.3 Actor and resource deletion semantics

- `acknowledgedBy`/`AlertEvent.actorId` → `users` `ON DELETE SET NULL` (evidence
  preserved in `alert_events`; acknowledgement timestamp retained).
- `AlertIncident.ruleId` and `workspaceId` → `RESTRICT` (history preserved; a
  rule/workspace with incidents cannot be deleted).
- `AlertEvent.incidentId` → `CASCADE` (events are meaningless without incident).
- Project/deployment/runtime are validated at write time and stored as plain
  UUIDs (no FK): deleting a resource does **not** rewrite historical incidents;
  their recorded identifiers are preserved. This is a deliberate trade-off to
  retain historical identity.

## A.4 Proposed disposable PostgreSQL validation plan (separate approval)

Apply the migration to a throwaway database only, e.g.:
`createdb cloudpilot_alert_validation` (or a `docker run` ephemeral PG on a
non-protected port), then `prisma migrate deploy` against it and assert:
- composite FK rejects a workspace incident referencing another workspace's rule;
- trigger rejects platform incident carrying workspace ids and cross-workspace
  project/deployment/runtime;
- partial unique index blocks a second ACTIVE/ACKNOWLEDGED incident per
  fingerprint but allows a new one after RESOLVED;
- lifecycle CHECK/trigger reject invalid transitions and inconsistent timestamps;
- bounded CHECK constraints reject oversized name/metadata/fingerprint.
Drop the disposable database afterward. The primary database is never touched.