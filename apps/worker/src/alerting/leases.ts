/**
 * CloudPilot — Distributed lease primitives (Phase 5.9.7.B)
 *
 * All timing uses PostgreSQL `now()` so replicas share one clock. A target is
 * claimed by a single owner via an atomic conditional UPDATE; the fencing token
 * is monotonically increased on every successful claim so a stale writer that
 * lost its lease is rejected at persistence time. These helpers issue exactly
 * one statement each and never hold a transaction across external I/O.
 */

import type { AlertScope } from "./domain/contracts.js";
import type { SqlClient, SqlRow } from "./db.js";

export interface ClaimedLease {
  leaseToken: string;
  fencingToken: string;
}

/** A due evaluation target with the identity needed to build its signal. */
export interface DueTarget {
  targetKey: string;
  ruleId: string;
  scope: AlertScope;
  workspaceId: string | null;
  projectId: string | null;
  deploymentId: string | null;
  runtimeInstanceId: string | null;
  runtimeGeneration: number | null;
}

function firstRow(result: { rows: SqlRow[] }): SqlRow | null {
  return result.rows.length > 0 ? (result.rows[0] ?? null) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
function asNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

/** Discover up to `limit` due, unleased targets, oldest due first. */
export async function findDueTargets(sql: SqlClient, limit: number): Promise<DueTarget[]> {
  const result = await sql.query(
    `SELECT "targetKey", "ruleId", "scope", "workspaceId", "projectId",
            "deploymentId", "runtimeInstanceId", "runtimeGeneration"
       FROM "alert_evaluation_states"
      WHERE "nextEvaluateAt" <= now()
        AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= now())
      ORDER BY "nextEvaluateAt"
      LIMIT $1`,
    [limit],
  );
  const targets: DueTarget[] = [];
  for (const row of result.rows) {
    const targetKey = asString(row["targetKey"]);
    const ruleId = asString(row["ruleId"]);
    const scope = row["scope"];
    if (targetKey === null || ruleId === null || (scope !== "PLATFORM" && scope !== "WORKSPACE")) continue;
    targets.push({
      targetKey,
      ruleId,
      scope,
      workspaceId: asString(row["workspaceId"]),
      projectId: asString(row["projectId"]),
      deploymentId: asString(row["deploymentId"]),
      runtimeInstanceId: asString(row["runtimeInstanceId"]),
      runtimeGeneration: asNumber(row["runtimeGeneration"]),
    });
  }
  return targets;
}

/**
 * Atomically claim a target's lease if it is free or expired. Returns the new
 * lease token and incremented fencing token, or null when another owner holds
 * a live lease.
 */
export async function claimLease(
  sql: SqlClient,
  targetKey: string,
  ownerId: string,
  leaseMs: number,
): Promise<ClaimedLease | null> {
  const result = await sql.query(
    `UPDATE "alert_evaluation_states"
        SET "leaseOwnerId" = $2,
            "leaseToken" = gen_random_uuid(),
            "leaseExpiresAt" = now() + ($3::int * interval '1 millisecond'),
            "fencingToken" = "fencingToken" + 1,
            "updatedAt" = now()
      WHERE "targetKey" = $1
        AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= now())
      RETURNING "leaseToken", "fencingToken"`,
    [targetKey, ownerId, leaseMs],
  );
  const row = firstRow(result);
  if (!row) return null;
  const leaseToken = row["leaseToken"];
  const fencingToken = row["fencingToken"];
  if (typeof leaseToken !== "string") return null;
  return { leaseToken, fencingToken: String(fencingToken) };
}

/** Extend a held lease; returns false when the owner/token no longer matches. */
export async function renewLease(
  sql: SqlClient,
  targetKey: string,
  ownerId: string,
  leaseToken: string,
  leaseMs: number,
): Promise<boolean> {
  const result = await sql.query(
    `UPDATE "alert_evaluation_states"
        SET "leaseExpiresAt" = now() + ($4::int * interval '1 millisecond'),
            "updatedAt" = now()
      WHERE "targetKey" = $1
        AND "leaseOwnerId" = $2
        AND "leaseToken" = $3
        AND "leaseExpiresAt" > now()
      RETURNING "id"`,
    [targetKey, ownerId, leaseToken, leaseMs],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Release a held lease without touching evaluation state. */
export async function releaseLease(
  sql: SqlClient,
  targetKey: string,
  ownerId: string,
  leaseToken: string,
): Promise<void> {
  await sql.query(
    `UPDATE "alert_evaluation_states"
        SET "leaseOwnerId" = NULL,
            "leaseToken" = NULL,
            "leaseExpiresAt" = NULL,
            "updatedAt" = now()
      WHERE "targetKey" = $1
        AND "leaseOwnerId" = $2
        AND "leaseToken" = $3`,
    [targetKey, ownerId, leaseToken],
  );
}

/**
 * Record a failed evaluation: increment the failure count, release the lease and
 * schedule the next attempt with capped exponential backoff (DB clock). Once the
 * failure count exceeds `maxAttempts` the target is parked far in the future so
 * retries stay bounded instead of spinning forever.
 */
export async function recordFailure(
  sql: SqlClient,
  targetKey: string,
  ownerId: string,
  leaseToken: string,
  baseMs: number,
  capMs: number,
  maxAttempts: number,
): Promise<void> {
  await sql.query(
    `UPDATE "alert_evaluation_states"
        SET "failureCount" = "failureCount" + 1,
            "lastErrorAt" = now(),
            "nextEvaluateAt" = CASE
              WHEN "failureCount" + 1 > $6::int
                THEN now() + interval '24 hours'
              ELSE now() + (
                LEAST($5::bigint, ($4::bigint * POWER(2, LEAST("failureCount", 10)))::bigint)
              ) * interval '1 millisecond'
            END,
            "leaseOwnerId" = NULL,
            "leaseToken" = NULL,
            "leaseExpiresAt" = NULL,
            "updatedAt" = now()
      WHERE "targetKey" = $1
        AND "leaseOwnerId" = $2
        AND "leaseToken" = $3`,
    [targetKey, ownerId, leaseToken, baseMs, capMs, maxAttempts],
  );
}

/**
 * Park a target far in the future and release its lease without counting a
 * failure. Used when a rule is missing/deleted so discovery does not spin on it.
 */
export async function parkTarget(
  sql: SqlClient,
  targetKey: string,
  ownerId: string,
  leaseToken: string,
): Promise<void> {
  await sql.query(
    `UPDATE "alert_evaluation_states"
        SET "nextEvaluateAt" = now() + interval '24 hours',
            "leaseOwnerId" = NULL,
            "leaseToken" = NULL,
            "leaseExpiresAt" = NULL,
            "updatedAt" = now()
      WHERE "targetKey" = $1
        AND "leaseOwnerId" = $2
        AND "leaseToken" = $3`,
    [targetKey, ownerId, leaseToken],
  );
}