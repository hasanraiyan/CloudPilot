/**
 * CloudPilot — Transactional alert persistence (Phase 5.9.7.B.2)
 *
 * A single transaction, opened only AFTER external signals have been collected:
 * (1) revalidate the rule identity, (2) revalidate the caller still holds a LIVE
 * lease at the expected fencing token (owner + token + fencing + not expired),
 * (3) revalidate resource ownership and runtime generation (supersession), so a
 * stale generation or re-scoped resource cannot write, (4) apply the decision to
 * the incident/event tables idempotently with durable observation dedup, and
 * (5) advance the evaluation state and release the lease. Any stale/changed/
 * superseded outcome throws so the transaction rolls back; legitimate resource
 * deletion is a no-op that preserves historical incidents.
 */

import type {
  AlertDecision, AlertMetricUnit, AlertScope, AlertSeverity, EvaluationState, MetricObservation,
} from "./domain/contracts.js";
import { errorCode, UNIQUE_VIOLATION, type SqlClient } from "./db.js";
import { alertScopeMatches } from "./adapters.js";

export interface PersistInput {
  targetKey: string;
  ownerId: string;
  leaseToken: string;
  fencingToken: string;
  ruleId: string;
  scope: AlertScope;
  workspaceId: string | null;
  projectId: string | null;
  deploymentId: string | null;
  runtimeInstanceId: string | null;
  runtimeGeneration: number | null;
  category: string;
  unit: AlertMetricUnit;
  severity: AlertSeverity;
  fingerprint: string | null;
  decision: AlertDecision;
  nextState: EvaluationState;
  counted: number;
  intervalMs: number;
  observationHistory?: { identity: string | null; observations: MetricObservation[] };
  containerId?: string;
  healthGeneration?: number;
}

export interface AppliedResult {
  status: "applied";
  incidentId: string | null;
  created: boolean;
  resolved: boolean;
}

export type PersistResult = AppliedResult | { status: "noop" };

/** Thrown to roll back when the lease/fencing/expiry guard no longer matches. */
export class StaleLeaseError extends Error {
  constructor() { super("stale lease or fencing token"); this.name = "StaleLeaseError"; }
}
/** Thrown to roll back when the rule identity or resource ownership changed. */
export class RuleChangedError extends Error {
  constructor() { super("rule identity or ownership changed"); this.name = "RuleChangedError"; }
}

type Tx = SqlClient;

function rowId(result: { rows: Record<string, unknown>[]; rowCount: number | null }): string | null {
  if ((result.rowCount ?? 0) <= 0) return null;
  const first = result.rows[0];
  const id = first?.["id"];
  return typeof id === "string" ? id : id == null ? null : String(id);
}

function leaseActive(value: unknown, nowMs: number): boolean {
  if (value instanceof Date) return value.getTime() > nowMs;
  if (typeof value === "number") return value > nowMs;
  if (typeof value === "string") return Date.parse(value) > nowMs;
  return false;
}

async function revalidateRule(tx: Tx, input: PersistInput): Promise<"ok" | "changed" | "disabled"> {
  const result = await tx.query(
    `SELECT "scope", "workspaceId", "projectId", "category", "unit", "enabled"
       FROM "alert_rules" WHERE "id" = $1 FOR SHARE`,
    [input.ruleId],
  );
  const row = result.rows[0];
  if (!row) return "changed";
  if (row["scope"] !== input.scope) return "changed";
  if ((row["workspaceId"] ?? null) !== input.workspaceId) return "changed";
  if (row["projectId"] != null && row["projectId"] !== input.projectId) return "changed";
  if (row["category"] !== input.category) return "changed";
  if (row["unit"] !== input.unit) return "changed";
  if (row["enabled"] === false) return "disabled";
  return "ok";
}

interface LeaseSnapshot { lastObservationKey: string | null }

async function revalidateLease(tx: Tx, input: PersistInput, nowMs: number): Promise<LeaseSnapshot | null> {
  const result = await tx.query(
    `SELECT "leaseOwnerId", "leaseToken", "fencingToken", "leaseExpiresAt", "lastObservationKey"
       FROM "alert_evaluation_states" WHERE "targetKey" = $1
         AND "ruleId" = $2 AND "scope" = $3
         AND "workspaceId" IS NOT DISTINCT FROM $4::uuid
         AND "projectId" IS NOT DISTINCT FROM $5::uuid
         AND "deploymentId" IS NOT DISTINCT FROM $6::uuid
         AND "runtimeInstanceId" IS NOT DISTINCT FROM $7::uuid
         AND "runtimeGeneration" IS NOT DISTINCT FROM $8::integer
         AND "leaseExpiresAt" > clock_timestamp()
       FOR UPDATE`,
    [input.targetKey, input.ruleId, input.scope, input.workspaceId, input.projectId,
      input.deploymentId, input.runtimeInstanceId, input.runtimeGeneration],
  );
  const row = result.rows[0];
  if (!row) return null;
  if (row["leaseOwnerId"] !== input.ownerId) return null;
  if (row["leaseToken"] !== input.leaseToken) return null;
  const current = BigInt(typeof row["fencingToken"] === "string" ? row["fencingToken"] : String(row["fencingToken"]));
  if (current !== BigInt(input.fencingToken)) return null;
  // An expired lease must never commit, even if owner/token/fencing still match.
  if (!leaseActive(row["leaseExpiresAt"], nowMs)) return null;
  const key = row["lastObservationKey"];
  return { lastObservationKey: key == null ? null : String(key) };
}

/**
 * Revalidate that the deployment/runtime still belongs to the rule's
 * workspace/project and that the runtime generation has not been superseded.
 * Returns "missing" for a legitimately deleted resource (preserve history, no
 * new writes) and "superseded" for an ownership/generation change (rollback).
 */
async function revalidateOwnership(tx: Tx, input: PersistInput): Promise<"ok" | "superseded" | "missing"> {
  if (input.deploymentId !== null) {
    const d = await tx.query(
      `SELECT "workspaceId", "projectId" FROM "deployments" WHERE "id" = $1 FOR UPDATE`,
      [input.deploymentId],
    );
    const row = d.rows[0];
    if (!row) return "missing";
    if ((row["workspaceId"] ?? null) !== input.workspaceId) return "superseded";
    if ((row["projectId"] ?? null) !== input.projectId) return "superseded";
  }
  if (input.runtimeInstanceId !== null) {
    const r = await tx.query(
      `SELECT "id", "workspaceId", "projectId", "deploymentId", "runtimeAttempt", "containerId"
         FROM "deployment_runtime_instances"
        WHERE "workspaceId" = $1 AND "projectId" = $2 AND "deploymentId" = $3
        ORDER BY "runtimeAttempt" DESC LIMIT 1 FOR UPDATE`,
      [input.workspaceId, input.projectId, input.deploymentId],
    );
    const row = r.rows[0];
    if (!row) return "missing";
    if ((row["workspaceId"] ?? null) !== input.workspaceId) return "superseded";
    if ((row["projectId"] ?? null) !== input.projectId) return "superseded";
    if ((row["deploymentId"] ?? null) !== input.deploymentId) return "superseded";
    const attempt = Number(row["runtimeAttempt"]);
    if (row["id"] !== input.runtimeInstanceId || attempt !== input.runtimeGeneration) return "superseded";
    if (input.containerId && row["containerId"] !== input.containerId) return "superseded";
    if (input.healthGeneration !== undefined) {
      const current = await tx.query(
        `SELECT "generation" FROM "deployment_health_states"
          WHERE "workspaceId" = $1 AND "projectId" = $2 AND "deploymentId" = $3 AND "runtimeInstanceId" = $4
          ORDER BY "generation" DESC LIMIT 1 FOR SHARE`,
        [input.workspaceId, input.projectId, input.deploymentId, input.runtimeInstanceId],
      );
      if (current.rows[0]?.["generation"] !== input.healthGeneration) return "superseded";
    }
  }
  return "ok";
}

async function insertOpenEvent(tx: Tx, incidentId: string): Promise<void> {
  await tx.query(
    `INSERT INTO "alert_events" ("incidentId", "type") VALUES ($1, 'OPENED')`,
    [incidentId],
  );
}

async function insertResolveEvent(tx: Tx, incidentId: string): Promise<void> {
  await tx.query(
    `INSERT INTO "alert_events" ("incidentId", "type", "metadata", "createdAt")
     SELECT "id", 'RESOLVED', $2::jsonb, "resolvedAt" FROM "alert_incidents" WHERE "id" = $1`,
    [incidentId, JSON.stringify({ reason: "recovered" })],
  );
}

async function findIncidentId(tx: Tx, fingerprint: string): Promise<string | null> {
  const result = await tx.query(
    `SELECT "id" FROM "alert_incidents"
      WHERE "fingerprint" = $1 AND "state" IN ('ACTIVE', 'ACKNOWLEDGED') LIMIT 1`,
    [fingerprint],
  );
  return rowId(result);
}

/** Upsert the unresolved incident for OPEN/UPDATE; returns id + created flag. */
async function upsertIncident(tx: Tx, input: PersistInput, value: number): Promise<{ id: string; created: boolean }> {
  const fp = input.fingerprint;
  if (fp === null) throw new RuleChangedError();
  const update = await tx.query(
    `UPDATE "alert_incidents"
        SET "occurrenceCount" = LEAST("occurrenceCount" + 1, 2147483647),
            "latestValue" = $2, "latestUnit" = $3,
            "lastObservedAt" = now(), "updatedAt" = now()
      WHERE "fingerprint" = $1 AND "state" IN ('ACTIVE', 'ACKNOWLEDGED')
      RETURNING "id"`,
    [fp, value, input.unit],
  );
  const updatedId = rowId(update);
  if (updatedId !== null) return { id: updatedId, created: false };
  try {
    const insert = await tx.query(
      `INSERT INTO "alert_incidents"
        ("ruleId", "fingerprint", "scope", "workspaceId", "projectId", "deploymentId",
         "runtimeInstanceId", "runtimeGeneration", "severity", "state", "occurrenceCount",
         "latestValue", "latestUnit", "firstObservedAt", "lastObservedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ACTIVE',1,$10,$11, now(), now())
       RETURNING "id"`,
      [input.ruleId, fp, input.scope, input.workspaceId, input.projectId, input.deploymentId,
        input.runtimeInstanceId, input.runtimeGeneration, input.severity, value, input.unit],
    );
    const id = rowId(insert);
    if (id === null) throw new Error("incident insert returned no id");
    return { id, created: true };
  } catch (error) {
    if (errorCode(error) === UNIQUE_VIOLATION) {
      const retry = await tx.query(
        `UPDATE "alert_incidents"
            SET "occurrenceCount" = LEAST("occurrenceCount" + 1, 2147483647),
                "latestValue" = $2, "latestUnit" = $3,
                "lastObservedAt" = now(), "updatedAt" = now()
          WHERE "fingerprint" = $1 AND "state" IN ('ACTIVE', 'ACKNOWLEDGED')
          RETURNING "id"`,
        [fp, value, input.unit],
      );
      const id = rowId(retry);
      if (id !== null) return { id, created: false };
    }
    throw error;
  }
}

async function resolveIncident(tx: Tx, input: PersistInput): Promise<{ id: string | null; resolved: boolean }> {
  const fp = input.fingerprint;
  if (fp === null) return { id: null, resolved: false };
  const result = await tx.query(
    `UPDATE "alert_incidents"
        SET "state" = 'RESOLVED',
            "resolvedAt" = GREATEST((clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3),
                                  "firstObservedAt", "acknowledgedAt"),
            "resolutionReason" = $2,
            "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "fingerprint" = $1 AND "state" IN ('ACTIVE', 'ACKNOWLEDGED')
      RETURNING "id"`,
    [fp, "recovered"],
  );
  const id = rowId(result);
  return id === null ? { id: null, resolved: false } : { id, resolved: true };
}

async function advanceStateAndRelease(tx: Tx, input: PersistInput, preserveProgress = false): Promise<boolean> {
  const lastMs = preserveProgress ? null : input.nextState.lastObservationMs;
  const result = await tx.query(
    `UPDATE "alert_evaluation_states"
        SET "breachStreak" = CASE WHEN $12 THEN "breachStreak" ELSE $2 END,
            "recoveryStreak" = CASE WHEN $12 THEN "recoveryStreak" ELSE $3 END,
            "consecutiveObservations" = CASE WHEN $12 THEN "consecutiveObservations" ELSE $4 END,
            "lastObservationKey" = CASE WHEN $6::timestamptz > "lastObservationAt" OR "lastObservationAt" IS NULL
                                        THEN $5 ELSE "lastObservationKey" END,
            "lastObservationAt" = GREATEST("lastObservationAt", $6::timestamptz),
            "observationHistory" = COALESCE($11::jsonb, "observationHistory"),
            "lastEvaluatedAt" = now(),
            "nextEvaluateAt" = now() + ($7::int * interval '1 millisecond'),
            "failureCount" = 0,
            "lastErrorAt" = NULL,
            "leaseOwnerId" = NULL,
            "leaseToken" = NULL,
            "leaseExpiresAt" = NULL,
            "updatedAt" = now()
      WHERE "targetKey" = $1
        AND "leaseOwnerId" = $8
        AND "leaseToken" = $9
        AND "fencingToken" = $10::bigint
        AND "leaseExpiresAt" > clock_timestamp()
      RETURNING "id"`,
    [
      input.targetKey,
      input.nextState.breachStreak,
      input.nextState.recoveryStreak,
      input.counted,
      lastMs === null ? null : String(lastMs),
      lastMs === null ? null : new Date(lastMs).toISOString(),
      input.intervalMs,
      input.ownerId,
      input.leaseToken,
      input.fencingToken,
      !preserveProgress && input.observationHistory ? JSON.stringify(input.observationHistory) : null,
      preserveProgress,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Apply a decision inside the caller's transaction. Returns applied/noop, or
 * throws StaleLeaseError / RuleChangedError to force a rollback.
 */
export async function persistDecision(tx: Tx, input: PersistInput, nowMs = Date.now()): Promise<PersistResult> {
  if (!alertScopeMatches(input.category, input.scope) || (input.scope === "WORKSPACE"
    ? !input.workspaceId || !input.projectId || !input.deploymentId || !input.runtimeInstanceId || input.runtimeGeneration === null
    : !!(input.workspaceId || input.projectId || input.deploymentId || input.runtimeInstanceId || input.runtimeGeneration !== null))) {
    throw new RuleChangedError();
  }
  const ruleStatus = await revalidateRule(tx, input);
  if (ruleStatus === "changed") throw new RuleChangedError();
  if (ruleStatus === "disabled") return { status: "noop" };

  const lease = await revalidateLease(tx, input, nowMs);
  if (lease === null) throw new StaleLeaseError();

  const ownership = await revalidateOwnership(tx, input);
  if (ownership === "superseded") throw new RuleChangedError();
  if (ownership === "missing") {
    // Legitimate resource deletion: never write, never delete history.
    await advanceStateAndRelease(tx, input);
    return { status: "noop" };
  }

  let incidentId: string | null = null;
  let created = false;
  let resolved = false;

  const observed = input.nextState.lastObservationMs;
  const previous = lease.lastObservationKey === null ? -Infinity : Number(lease.lastObservationKey);
  const fresh = observed !== null && Number.isFinite(observed) && observed <= nowMs && observed > previous;
  if (observed !== null && !fresh) {
    if (!await advanceStateAndRelease(tx, input, true)) throw new StaleLeaseError();
    return { status: "noop" };
  }
  const decision: AlertDecision = fresh ? input.decision : { kind: "NO_CHANGE" };
  const kind = decision.kind;
  if (kind === "OPEN") {
    const upsert = await upsertIncident(tx, input, decision.value);
    incidentId = upsert.id;
    created = upsert.created;
    if (created) await insertOpenEvent(tx, upsert.id);
  } else if (kind === "UPDATE") {
    const key = input.nextState.lastObservationMs === null ? null : String(input.nextState.lastObservationMs);
    if (key !== null && key === lease.lastObservationKey) {
      // Durable dedup: identical observation already counted — do not inflate.
      incidentId = await findIncidentId(tx, input.fingerprint ?? "");
    } else {
      const upsert = await upsertIncident(tx, input, decision.value);
      incidentId = upsert.id;
      created = upsert.created;
      if (created) await insertOpenEvent(tx, upsert.id);
    }
  } else if (kind === "RESOLVE") {
    const r = await resolveIncident(tx, input);
    incidentId = r.id;
    resolved = r.resolved;
    if (r.resolved && r.id !== null) await insertResolveEvent(tx, r.id);
  }

  const advanced = await advanceStateAndRelease(tx, input);
  if (!advanced) throw new StaleLeaseError();

  return { status: "applied", incidentId, created, resolved };
}
