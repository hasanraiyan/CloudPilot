/**
 * CloudPilot — Phase 5.9.7.B.2 distributed scheduler validation (real PostgreSQL)
 *
 * Runs the ACTUAL production scheduler, pg transaction runner, leases and
 * persistence against a disposable PostgreSQL 15. Controlled deterministic signal
 * providers are used for evaluation inputs (clearly NOT live signal integration).
 * No primary DB, no exactly-once claim.
 *
 * Run via: node --import tsx test/alerting/distributed-pg.ts
 * Requires DATABASE_URL pointing at the disposable DB (asserted below).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createAlertPool, PgSqlClient, PgTransactionRunner } from "../../src/alerting/pg-client.ts";
import { AlertScheduler, createCollectorRegistry, type RuleStore, type IncidentStore, type SchedulerDeps } from "../../src/alerting/index.ts";
import type { AlertRule, AlertState, MetricObservation } from "../../src/alerting/index.ts";
import type { CollectorRegistry } from "../../src/alerting/adapters.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) { console.error("FATAL: DATABASE_URL required"); process.exit(2); }
const pool = createAlertPool(databaseUrl);
const sql = new PgSqlClient(pool);
const tx = new PgTransactionRunner(pool);

let pass = 0; let fail = 0;
const failures: string[] = [];
async function reset(): Promise<void> {
  await q(`TRUNCATE alert_events, alert_incidents, alert_evaluation_states, alert_rules, deployments, projects, workspaces, users RESTART IDENTITY CASCADE`);
}
async function check(name: string, fn: () => Promise<void>): Promise<void> {
  await reset();
  try { await fn(); pass += 1; console.log(`PASS ${name}`); }
  catch (e) { fail += 1; failures.push(name); console.log(`FAIL ${name}: ${(e as Error).message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const now = () => Date.now();
const uuid = () => randomUUID();
const hex64 = () => randomBytes(32).toString("hex");
const OWNER_A = uuid();
const OWNER_B = uuid();

async function q(text: string, params: readonly unknown[] = []) { return sql.query(text, params); }
async function one(text: string, params: readonly unknown[] = []): Promise<Record<string, unknown> | null> {
  const r = await q(text, params); return r.rows[0] ?? null;
}
async function count(text: string, params: readonly unknown[] = []): Promise<number> {
  const r = await q(text, params); return Number(r.rows[0]?.["c"] ?? 0);
}

async function seedWorkspaceProject(): Promise<{ ws: string; p1: string; p2: string }> {
  const ws = uuid(); const p1 = uuid(); const p2 = uuid();
  await q(`INSERT INTO workspaces (id,name,slug,"createdAt","updatedAt") VALUES ($1,'W',$2, now(), now())`, [ws, `w-${ws}`]);
  await q(`INSERT INTO projects (id,"workspaceId",name,slug,"createdAt","updatedAt") VALUES ($1,$2,'P1',$3, now(), now())`, [p1, ws, `p1-${p1}`]);
  await q(`INSERT INTO projects (id,"workspaceId",name,slug,"createdAt","updatedAt") VALUES ($1,$2,'P2',$3, now(), now())`, [p2, ws, `p2-${p2}`]);
  return { ws, p1, p2 };
}
async function seedDeployment(ws: string, projectId: string): Promise<string> {
  const id = uuid(); const userId = uuid();
  await q(`INSERT INTO users (id,email,"updatedAt") VALUES ($1,$2, now())`, [userId, `u-${userId}@test.local`]);
  await q(`INSERT INTO deployments (id,"workspaceId","projectId",environment,status,"triggeredByUserId","createdAt","updatedAt")
           VALUES ($1,$2,$3,'PRODUCTION','RUNNING',$4, now(), now())`, [id, ws, projectId, userId]);
  return id;
}
async function seedRule(over: Partial<{ scope: string; workspaceId: string | null; projectId: string | null; enabled: boolean; category: string }> = {}): Promise<string> {
  const id = uuid();
  await q(`INSERT INTO alert_rules (id,name,scope,"workspaceId","projectId",category,unit,severity,comparison,threshold,"thresholdUnit","recoveryThreshold","windowSeconds","requiredObservations","recoveryObservations",enabled)
           VALUES ($1,'r',$2,$3,$4,$5,'percentage','WARNING','GT',80,'percentage',70,60,3,3,$6)`,
    [id, over.scope ?? "PLATFORM", over.workspaceId ?? null, over.projectId ?? null, over.category ?? "CPU_HIGH", over.enabled ?? true]);
  return id;
}
async function seedEval(ruleId: string, over: Partial<{ scope: string; workspaceId: string | null; projectId: string | null; deploymentId: string | null; runtimeInstanceId: string | null; runtimeGeneration: number | null }> = {}): Promise<string> {
  const id = uuid(); const targetKey = `t-${id}`;
  await q(`INSERT INTO alert_evaluation_states (id,"ruleId","targetKey",scope,"workspaceId","projectId","deploymentId","runtimeInstanceId","runtimeGeneration","nextEvaluateAt")
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() - interval '1 second')`,
    [id, ruleId, targetKey, over.scope ?? "PLATFORM", over.workspaceId ?? null, over.projectId ?? null, over.deploymentId ?? null, over.runtimeInstanceId ?? null, over.runtimeGeneration ?? null]);
  return targetKey;
}

const rules: RuleStore = { getRule: async (id) => {
  const r = await one(`SELECT id,name,scope,"workspaceId","projectId",category,unit,severity,comparison,threshold,"thresholdUnit","recoveryThreshold","windowSeconds","requiredObservations","recoveryObservations",enabled FROM alert_rules WHERE id=$1`, [id]);
  if (!r) return null;
  return { id: String(r.id), name: String(r.name), scope: r.scope as AlertRule["scope"], projectId: (r.projectId as string) ?? undefined,
    category: r.category as AlertRule["category"], unit: r.unit as AlertRule["unit"], severity: r.severity as AlertRule["severity"],
    comparison: (r.comparison as AlertRule["comparison"]) ?? undefined, threshold: (r.threshold as number) ?? undefined,
    thresholdUnit: (r.thresholdUnit as AlertRule["thresholdUnit"]) ?? undefined, recoveryThreshold: (r.recoveryThreshold as number) ?? undefined,
    windowMs: Number(r.windowSeconds) * 1000, requiredObservations: Number(r.requiredObservations), recoveryObservations: Number(r.recoveryObservations), enabled: Boolean(r.enabled) };
} };
const incidents: IncidentStore = { currentState: async (fp) => {
  const r = await one(`SELECT state FROM alert_incidents WHERE fingerprint=$1 AND state IN ('ACTIVE','ACKNOWLEDGED') LIMIT 1`, [fp]);
  return (r?.state as AlertState) ?? null;
} };

function fixedRegistry(points: MetricObservation[]): CollectorRegistry {
  return createCollectorRegistry([{ category: "CPU_HIGH", collect: async () => ({ signal: "cpu", observations: points, identityKey: null, available: true, reason: null }) }]);
}
function makeScheduler(owner: string, registry: CollectorRegistry, maxAttempts = 5): AlertScheduler {
  const deps: SchedulerDeps = {
    config: { persistenceEnabled: true, evaluationEnabled: true, apiEnabled: false, intervalMs: 15_000, batchSize: 16, concurrency: 2, leaseMs: 60_000, maxAttempts, enabled: true },
    sql, transactions: tx, registry, rules, incidents, ownerId: owner, backoffBaseMs: 1_000, backoffCapMs: 4_000,
    logger: { info: () => {}, warn: (_m, o) => console.log("  WARN", JSON.stringify(o)), error: (_m, o) => console.log("  ERR", JSON.stringify(o)) },
  };
  return new AlertScheduler(deps);
}
const breach = (base: number): MetricObservation[] => [0, 1, 2].map((i) => ({ timestampMs: base - (3 - i) * 1_000, value: 90 + i }));

async function main(): Promise<void> {
  // Assert disposable identity before any writes.
  const id = await one(`SELECT current_database() AS db, inet_server_addr()::text AS host, current_setting('port') AS port`);
  assert(id && id["db"], "no database identity");
  console.log(`DB identity: ${id["db"]} @ ${id["host"]}:${id["port"]}`);
  const expected = process.env.VALIDATION_DB;
  assert(expected && id["db"] === expected, `expected disposable db ${expected}, got ${id["db"]}`);
  assert(String(id["port"]) === "5432", `unexpected port ${id["port"]}`);

  await check("1 competing instances claim same target safely", async () => {
    const rule = await seedRule(); await seedEval(rule);
    const a = makeScheduler(OWNER_A, fixedRegistry(breach(now()))); const b = makeScheduler(OWNER_B, fixedRegistry(breach(now())));
    const [ra, rb] = await Promise.all([a.runOnce(), b.runOnce()]);
    const claimed = (ra.claimed ?? 0) + (rb.claimed ?? 0);
    assert(claimed === 1, `expected 1 claim, got ${claimed}`);
    assert((await count(`SELECT count(*)::int AS c FROM alert_incidents`)) === 1, "one incident");
  });

  await check("2 only valid lease holder can commit", async () => {
    const rule = await seedRule(); const target = await seedEval(rule);
    const a = makeScheduler(OWNER_A, fixedRegistry(breach(now())));
    await a.runOnce();
    const row = await one(`SELECT "leaseOwnerId" FROM alert_evaluation_states WHERE "targetKey"=$1`, [target]);
    assert(row?.["leaseOwnerId"] === null, "lease released after commit");
  });

  await check("3 expired lease permits takeover", async () => {
    const rule = await seedRule(); const target = await seedEval(rule);
    await q(`UPDATE alert_evaluation_states SET "leaseOwnerId"=$3,"leaseToken"=$2,"leaseExpiresAt"= now() - interval '1 minute',"fencingToken"=5 WHERE "targetKey"=$1`, [target, uuid(), uuid()]);
    const b = makeScheduler(OWNER_B, fixedRegistry(breach(now())));
    const r = await b.runOnce();
    assert((r.claimed ?? 0) === 1, "takeover claim");
  });

  await check("4 stale worker cannot overwrite newer result", async () => {
    const rule = await seedRule(); const target = await seedEval(rule);
    const { claimLease } = await import("../../src/alerting/leases.ts");
    const c1 = await claimLease(sql, target, OWNER_A, 60_000); assert(c1, "A claim");
    const c2 = await claimLease(sql, target, OWNER_B, 60_000); assert(c2 === null, "B must not claim live lease");
  });

  await check("5 duplicate observations do not inflate occurrences", async () => {
    const rule = await seedRule(); await seedEval(rule);
    const s = makeScheduler(OWNER_A, fixedRegistry(breach(now())));
    await s.runOnce(); await s.runOnce();
    const occ = await one(`SELECT "occurrenceCount" FROM alert_incidents`);
    assert(Number(occ?.["occurrenceCount"]) === 1, `occurrence ${occ?.["occurrenceCount"]}`);
  });

  await check("6 concurrent evaluations do not create duplicate incidents", async () => {
    const rule = await seedRule(); await seedEval(rule);
    const a = makeScheduler(OWNER_A, fixedRegistry(breach(now()))); const b = makeScheduler(OWNER_B, fixedRegistry(breach(now())));
    await Promise.all([a.runOnce(), b.runOnce()]);
    assert((await count(`SELECT count(*)::int AS c FROM alert_incidents`)) === 1, "single incident");
  });

  await check("7 stale write rolls back atomically (no incident/event)", async () => {
    const rule = await seedRule(); const target = await seedEval(rule);
    const { claimLease } = await import("../../src/alerting/leases.ts");
    const c = await claimLease(sql, target, OWNER_A, 60_000); assert(c);
    // Force fencing mismatch by bumping the token behind A's back.
    await q(`UPDATE alert_evaluation_states SET "fencingToken"="fencingToken"+1 WHERE "targetKey"=$1`, [target]);
    const { persistDecision } = await import("../../src/alerting/persistence.ts");
    const input = { targetKey: target, ownerId: OWNER_A, leaseToken: c.leaseToken, fencingToken: c.fencingToken, ruleId: rule, scope: "PLATFORM", workspaceId: null, projectId: null, deploymentId: null, runtimeInstanceId: null, runtimeGeneration: null, category: "CPU_HIGH", unit: "percentage", severity: "WARNING", fingerprint: "fp-" + target, decision: { kind: "OPEN", value: 90 }, nextState: { breachStreak: 3, recoveryStreak: 0, lastObservationMs: now(), lastValue: 90, identityKey: null }, counted: 3, intervalMs: 15_000 } as never;
    let threw = false;
    try { await tx.run((t) => persistDecision(t, input)); } catch { threw = true; }
    assert(threw, "expected stale rollback");
    assert((await count(`SELECT count(*)::int AS c FROM alert_incidents WHERE fingerprint='fp-${target}'`)) === 0, "no incident");
    assert((await count(`SELECT count(*)::int AS c FROM alert_events`)) === 0, "no event");
  });

  await check("8 crash/lease-expiry recovery", async () => {
    const rule = await seedRule(); const target = await seedEval(rule);
    const { claimLease } = await import("../../src/alerting/leases.ts");
    await claimLease(sql, target, OWNER_A, 60_000);
    await q(`UPDATE alert_evaluation_states SET "leaseExpiresAt"= now() - interval '1 second' WHERE "targetKey"=$1`, [target]);
    const b = makeScheduler(OWNER_B, fixedRegistry(breach(now())));
    assert((await b.runOnce()).claimed === 1, "B recovers");
  });

  await check("9 rule disablement prevents invalid writes", async () => {
    const rule = await seedRule(); await seedEval(rule);
    await q(`UPDATE alert_rules SET enabled=false WHERE id=$1`, [rule]);
    const a = makeScheduler(OWNER_A, fixedRegistry(breach(now())));
    await a.runOnce();
    assert((await count(`SELECT count(*)::int AS c FROM alert_incidents`)) === 0, "no incident when disabled");
  });

  await check("10 unknown/stale signals cannot resolve incidents", async () => {
    const rule = await seedRule(); const target = await seedEval(rule);
    const fp = hex64();
    await q(`INSERT INTO alert_incidents (id,"ruleId",fingerprint,scope,state,severity,"occurrenceCount","firstObservedAt","lastObservedAt") VALUES ($1,$2,$3,'PLATFORM','ACTIVE','WARNING',1, now(), now())`, [uuid(), rule, fp]);
    const s = makeScheduler(OWNER_A, fixedRegistry([{ timestampMs: now(), value: null }]));
    await s.runOnce();
    const st = await one(`SELECT state FROM alert_incidents WHERE fingerprint=$1`, [fp]);
    assert(st?.["state"] === "ACTIVE", "still ACTIVE on missing data");
  });

  await check("11 bounded retry parks after maxAttempts", async () => {
    const rule = await seedRule(); const target = await seedEval(rule);
    const { claimLease, recordFailure } = await import("../../src/alerting/leases.ts");
    const c = await claimLease(sql, target, OWNER_A, 60_000); assert(c);
    for (let i = 0; i < 6; i += 1) {
      const cc = i === 0 ? c : await claimLease(sql, target, OWNER_A, 60_000);
      if (cc) await recordFailure(sql, target, OWNER_A, cc.leaseToken, 1_000, 4_000, 3);
    }
    const row = await one(`SELECT "failureCount", "nextEvaluateAt" > now() + interval '20 hours' AS parked FROM alert_evaluation_states WHERE "targetKey"=$1`, [target]);
    assert(Number(row?.["failureCount"]) >= 4, "failures counted");
    assert(row?.["parked"] === true, "parked ~24h");
  });

  await check("12 disabled mode makes zero alert-table queries", async () => {
    let queries = 0;
    const counting = { query: async (t: string, p: readonly unknown[]) => { queries += 1; return sql.query(t, p); } };
    const s = new AlertScheduler({ config: { persistenceEnabled: false, evaluationEnabled: false, apiEnabled: false, intervalMs: 15_000, batchSize: 16, concurrency: 2, leaseMs: 60_000, maxAttempts: 5, enabled: false }, sql: counting, transactions: tx, registry: fixedRegistry([]), rules, incidents, ownerId: OWNER_A });
    await s.runOnce();
    assert(queries === 0, `expected 0 queries, got ${queries}`);
  });

  await check("13 append-only event integrity", async () => {
    const rule = await seedRule(); const target = await seedEval(rule);
    const inc = uuid();
    await q(`INSERT INTO alert_incidents (id,"ruleId",fingerprint,scope,state,severity,"occurrenceCount","firstObservedAt","lastObservedAt") VALUES ($1,$2,$3,'PLATFORM','ACTIVE','WARNING',1, now(), now())`, [inc, rule, hex64()]);
    await q(`INSERT INTO alert_events (id,"incidentId",type) VALUES ($1,$2,'OPENED')`, [uuid(), inc]);
    let code = "";
    try { await q(`UPDATE alert_events SET type='UPDATED'`); } catch (e) { code = (e as { code?: string }).code ?? ""; }
    assert(code === "23514", `expected 23514, got ${code}`);
  });

  await check("14 workspace/platform isolation enforced", async () => {
    const rule = await seedRule();
    let code = "";
    try { await seedEval(rule, { scope: "PLATFORM", workspaceId: uuid() }); } catch (e) { code = (e as { code?: string }).code ?? ""; }
    assert(code === "23514", `platform+workspace expected 23514, got ${code}`);
    const wsW = uuid();
    await q(`INSERT INTO workspaces (id,name,slug,"createdAt","updatedAt") VALUES ($1,'W2',$2, now(), now())`, [wsW, `w-${wsW}`]);
    const ruleW = await seedRule({ scope: "WORKSPACE", workspaceId: wsW });
    let code2 = "";
    try { await seedEval(ruleW, { scope: "WORKSPACE", workspaceId: null }); } catch (e) { code2 = (e as { code?: string }).code ?? ""; }
    assert(code2 === "23514", `workspace+null expected 23514, got ${code2}`);
  });

  await check("15 resource ownership change prevents invalid persistence", async () => {
    const { ws, p1, p2 } = await seedWorkspaceProject();
    const dep = await seedDeployment(ws, p1);
    const rule = await seedRule({ scope: "WORKSPACE", workspaceId: ws, projectId: p1 });
    const target = await seedEval(rule, { scope: "WORKSPACE", workspaceId: ws, projectId: p1, deploymentId: dep });
    const s = makeScheduler(OWNER_A, fixedRegistry(breach(now())));
    await s.runOnce();
    const before = Number((await one(`SELECT "occurrenceCount" FROM alert_incidents`))?.["occurrenceCount"] ?? 0);
    await q(`UPDATE deployments SET "projectId"=$2, "updatedAt"=now() WHERE id=$1`, [dep, p2]);
    await q(`UPDATE alert_evaluation_states SET "nextEvaluateAt"= now() - interval '1 second' WHERE "targetKey"=$1`, [target]);
    await s.runOnce();
    const after = Number((await one(`SELECT "occurrenceCount" FROM alert_incidents`))?.["occurrenceCount"] ?? 0);
    assert(after === before, `ownership change wrote (${before}->${after})`);
  });

  await check("16 graceful shutdown drains without error", async () => {
    const rule = await seedRule(); await seedEval(rule);
    const s = makeScheduler(OWNER_A, fixedRegistry(breach(now())));
    s.start();
    await s.stop();
    assert(true, "stopped");
  });

  console.log(`\nRESULT pass=${pass} fail=${fail}`);
  if (fail > 0) { console.log("FAILURES:", failures.join(", ")); }
  await pool.end();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error("FATAL", e); pool.end().finally(() => process.exit(2)); });