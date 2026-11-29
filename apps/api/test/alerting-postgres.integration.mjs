// CloudPilot Phase 5.9.7.A.2 — disposable PostgreSQL integration validation.
// Requires DATABASE_URL (disposable DB only). Not part of the unit test glob.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";

const { Client } = pg;
const conn = process.env.DATABASE_URL;
if (!conn) { console.error("DATABASE_URL not set"); process.exit(2); }

const HEX = () => randomBytes(32).toString("hex");
let pass = 0; const failures = [];
const ok = (label) => { pass += 1; console.log(`PASS ${label}`); };
const fail = (label, detail) => { failures.push(`${label}: ${detail}`); console.error(`FAIL ${label}: ${detail}`); };

async function expectCode(label, codeOrSet, fn) {
  const codes = Array.isArray(codeOrSet) ? codeOrSet : [codeOrSet];
  try { await fn(); fail(label, `expected error ${codes.join("|")} but succeeded`); }
  catch (e) {
    if (e && codes.includes(e.code)) ok(`${label} (${e.code})`);
    else fail(label, `expected ${codes.join("|")} got ${e && e.code} ${e && e.message}`);
  }
}

const now = () => new Date().toISOString();

async function insertRule(c, o) {
  const id = o.id ?? randomUUID();
  await c.query(
    `INSERT INTO alert_rules (id,name,description,category,scope,"workspaceId","projectId",severity,unit,comparison,threshold,"thresholdUnit","recoveryThreshold","windowSeconds","requiredObservations","recoveryObservations",enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [id, o.name ?? "r", o.description ?? null, o.category ?? "CPU_HIGH", o.scope,
     o.workspaceId ?? null, o.projectId ?? null, o.severity ?? "WARNING", o.unit ?? "percentage",
     o.comparison ?? "GT", o.threshold ?? 80, o.thresholdUnit ?? null, o.recoveryThreshold ?? null,
     o.windowSeconds ?? 60, o.requiredObservations ?? 3, o.recoveryObservations ?? 3, o.enabled ?? false],
  );
  return id;
}

async function insertIncident(c, o) {
  const id = o.id ?? randomUUID();
  await c.query(
    `INSERT INTO alert_incidents (id,"ruleId",fingerprint,scope,"workspaceId","projectId","deploymentId","runtimeInstanceId","runtimeGeneration",severity,state,"occurrenceCount","latestValue","latestUnit","firstObservedAt","lastObservedAt","acknowledgedAt","acknowledgedBy","resolvedAt","resolutionReason",metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [id, o.ruleId, o.fingerprint, o.scope, o.workspaceId ?? null, o.projectId ?? null, o.deploymentId ?? null,
     o.runtimeInstanceId ?? null, o.runtimeGeneration ?? null, o.severity ?? "WARNING", o.state ?? "ACTIVE",
     o.occurrenceCount ?? 1, o.latestValue ?? null, o.latestUnit ?? null, o.firstObservedAt ?? now(),
     o.lastObservedAt ?? now(), o.acknowledgedAt ?? null, o.acknowledgedBy ?? null, o.resolvedAt ?? null,
     o.resolutionReason ?? null, o.metadata === undefined ? null : JSON.stringify(o.metadata)],
  );
  return id;
}

async function main() {
  const c = new Client({ connectionString: conn });
  await c.connect();
  try {
    // 1. Identity
    const idn = await c.query("SELECT current_database() db, current_user usr, version() v");
    console.log(`DB identity: ${idn.rows[0].db} user=${idn.rows[0].usr} pg=${idn.rows[0].v.split(",")[0]}`);
    assert.ok(/PostgreSQL 15/.test(idn.rows[0].v), "expected PostgreSQL 15");
    ok("database identity is PostgreSQL 15");

    // 2. Schema objects
    const enums = await c.query("SELECT typname FROM pg_type WHERE typname LIKE 'Alert%'");
    assert.ok(enums.rows.length >= 7, "alert enums");
    const tables = await c.query("SELECT tablename FROM pg_tables WHERE tablename IN ('alert_rules','alert_incidents','alert_events')");
    assert.equal(tables.rows.length, 3);
    const fks = await c.query(`SELECT conname FROM pg_constraint WHERE conname IN ('ai_rule_fkey','ai_rule_ws_fkey','ai_workspace_fkey','ai_ack_user_fkey','ae_incident_fkey','ae_actor_fkey','ar_workspace_fkey')`);
    assert.ok(fks.rows.length >= 7, `fks ${fks.rows.length}`);
    const trg = await c.query("SELECT tgname FROM pg_trigger WHERE tgname IN ('alert_incidents_consistency_trg','alert_incidents_lifecycle_trg')");
    assert.equal(trg.rows.length, 2);
    const idx = await c.query("SELECT indexdef FROM pg_indexes WHERE indexname='ai_unresolved_fingerprint_key'");
    assert.ok(/UNIQUE/.test(idx.rows[0].indexdef) && /WHERE/i.test(idx.rows[0].indexdef) && /ACTIVE/.test(idx.rows[0].indexdef), "partial unique predicate");
    const checks = await c.query("SELECT conname FROM pg_constraint WHERE contype='c' AND conname LIKE 'ai_%' OR conname LIKE 'ar_%'");
    assert.ok(checks.rows.length >= 8, `checks ${checks.rows.length}`);
    ok(`schema objects (enums=${enums.rows.length}, fks=${fks.rows.length}, triggers=${trg.rows.length}, checks=${checks.rows.length})`);

    // 3. Fixtures: two workspaces
    const wsA = randomUUID(), wsB = randomUUID(), uA = randomUUID(), uB = randomUUID(), uDel = randomUUID();
    const pA = randomUUID(), pB = randomUUID(), dA = randomUUID(), dB = randomUUID();
    const rA = null, rB = randomUUID(); // rB is a foreign/nonexistent runtime id (ownership rejected)
    for (const [ws, u] of [[wsA, uA], [wsB, uB]]) {
      await c.query(`INSERT INTO workspaces (id,name,slug,"createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`, [ws, `ws-${ws.slice(0,6)}`, `slug-${ws.slice(0,6)}`]);
      await c.query(`INSERT INTO users (id,email,"createdAt","updatedAt") VALUES ($1,$2,now(),now())`, [u, `${u}@t.local`]);
    }
    await c.query(`INSERT INTO users (id,email,"createdAt","updatedAt") VALUES ($1,$2,now(),now())`, [uDel, `${uDel}@t.local`]);
    await c.query(`INSERT INTO projects (id,"workspaceId",name,slug,"createdAt","updatedAt") VALUES ($1,$2,'p',$3,$4,$4)`, [pA, wsA, `p-${pA.slice(0,6)}`, now()]);
    await c.query(`INSERT INTO projects (id,"workspaceId",name,slug,"createdAt","updatedAt") VALUES ($1,$2,'p',$3,$4,$4)`, [pB, wsB, `p-${pB.slice(0,6)}`, now()]);
    await c.query(`INSERT INTO deployments (id,"workspaceId","projectId",environment,status,"triggeredByUserId","createdAt","updatedAt") VALUES ($1,$2,$3,'PRODUCTION','RUNNING',$4,$5,$5)`, [dA, wsA, pA, uA, now()]);
    await c.query(`INSERT INTO deployments (id,"workspaceId","projectId",environment,status,"triggeredByUserId","createdAt","updatedAt") VALUES ($1,$2,$3,'PRODUCTION','RUNNING',$4,$5,$5)`, [dB, wsB, pB, uB, now()]);
    ok("fixtures seeded (2 workspaces/users/projects/deployments)");

    const ruleA = await insertRule(c, { scope: "WORKSPACE", workspaceId: wsA });
    const ruleB = await insertRule(c, { scope: "WORKSPACE", workspaceId: wsB });
    const rulePlat = await insertRule(c, { scope: "PLATFORM" });
    const ruleProjA = await insertRule(c, { scope: "WORKSPACE", workspaceId: wsA, projectId: pA });
    ok("rules seeded");

    // 4. Isolation matrix
    const fp = () => HEX();
    await expectCode("cross-workspace incident→rule", ["23503", "23514"], () => insertIncident(c, { ruleId: ruleA, fingerprint: fp(), scope: "WORKSPACE", workspaceId: wsB }));
    await expectCode("workspace incident→platform rule", ["23503", "23514"], () => insertIncident(c, { ruleId: rulePlat, fingerprint: fp(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 }));
    await expectCode("platform incident→workspace rule", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: fp(), scope: "PLATFORM" }));
    await expectCode("platform incident carrying workspace", "23514", () => insertIncident(c, { ruleId: rulePlat, fingerprint: fp(), scope: "PLATFORM", workspaceId: wsA }));
    await expectCode("project of another workspace", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: fp(), scope: "WORKSPACE", workspaceId: wsA, projectId: pB }));
    await expectCode("deployment of unrelated project", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: fp(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dB }));
    await expectCode("runtime of unrelated deployment", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: fp(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rB }));
    await expectCode("project-scoped rule unrelated project", "23514", () => insertIncident(c, { ruleId: ruleProjA, fingerprint: fp(), scope: "WORKSPACE", workspaceId: wsA, projectId: pB }));
    await expectCode("nonexistent project", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: fp(), scope: "WORKSPACE", workspaceId: wsA, projectId: randomUUID() }));
    // control valid
    const ctrl = await insertIncident(c, { ruleId: ruleA, fingerprint: fp(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 });
    ok("valid control incident accepted");

    // rule mutation limitation
    await c.query(`UPDATE alert_rules SET scope='PLATFORM', "workspaceId"=NULL WHERE id=$1`, [ruleB]);
    const afterMut = await c.query(`SELECT scope FROM alert_rules WHERE id=$1`, [ruleB]);
    assert.equal(afterMut.rows[0].scope, "PLATFORM");
    ok("rule scope mutation allowed (documented limitation: incidents not re-validated)");
    await c.query(`UPDATE alert_rules SET scope='WORKSPACE', "workspaceId"=$2 WHERE id=$1`, [ruleB, wsB]);

    // 5. Concurrent dedup
    const c1 = new Client({ connectionString: conn }); await c1.connect();
    const c2 = new Client({ connectionString: conn }); await c2.connect();
    try {
      const fpDedup = HEX();
      await c1.query("BEGIN"); await c2.query("BEGIN");
      await insertIncident(c1, { ruleId: ruleA, fingerprint: fpDedup, scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 });
      const p2 = c2.query(`INSERT INTO alert_incidents (id,"ruleId",fingerprint,scope,"workspaceId","projectId","deploymentId","runtimeInstanceId","runtimeGeneration",severity,state,"firstObservedAt","lastObservedAt") VALUES ($1,$2,$3,'WORKSPACE',$4,$5,$6,$7,0,'WARNING','ACTIVE',now(),now())`,
        [randomUUID(), ruleA, fpDedup, wsA, pA, dA, rA]).then(() => "ok").catch((e) => e.code);
      await c1.query("COMMIT");
      const r2 = await p2;
      await c2.query("ROLLBACK").catch(() => {});
      if (r2 === "23505") ok("concurrent ACTIVE dedup (23505)"); else fail("concurrent ACTIVE dedup", `got ${r2}`);

      // ACK dedup
      const fpAck = HEX();
      const ackId = await insertIncident(c, { ruleId: ruleA, fingerprint: fpAck, scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 });
      await c.query(`UPDATE alert_incidents SET state='ACKNOWLEDGED', "acknowledgedAt"=now(), "acknowledgedBy"=$2 WHERE id=$1`, [ackId, uA]);
      await expectCode("ACK incident dedup", "23505", () => insertIncident(c, { ruleId: ruleA, fingerprint: fpAck, scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 }));

      // resolved permits new
      await c.query(`UPDATE alert_incidents SET state='RESOLVED', "resolvedAt"=now(), "resolutionReason"='ok' WHERE id=$1`, [ackId]);
      await insertIncident(c, { ruleId: ruleA, fingerprint: fpAck, scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 });
      ok("resolved incident permits a new incident with same fingerprint");

      // different fingerprints coexist
      await insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 });
      ok("different fingerprints coexist");

      // failed txn leaves no partial state
      const before = (await c.query(`SELECT count(*)::int n FROM alert_incidents WHERE fingerprint=$1`, [fpDedup])).rows[0].n;
      await c2.query("BEGIN");
      await expectCode("rollback leaves no state", "23505", () => c2.query(`INSERT INTO alert_incidents (id,"ruleId",fingerprint,scope,"workspaceId",severity,state,"firstObservedAt","lastObservedAt") VALUES ($1,$2,$3,'WORKSPACE',$4,'WARNING','ACTIVE',now(),now())`, [randomUUID(), ruleA, fpDedup, wsA]));
      await c2.query("ROLLBACK");
      const after = (await c.query(`SELECT count(*)::int n FROM alert_incidents WHERE fingerprint=$1`, [fpDedup])).rows[0].n;
      assert.equal(before, after); ok("failed transaction leaves state unchanged");
    } finally { await c1.end().catch(() => {}); await c2.end().catch(() => {}); }

    // 6. Lifecycle
    const lc = await insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 });
    await c.query(`UPDATE alert_incidents SET state='ACKNOWLEDGED', "acknowledgedAt"=now(), "acknowledgedBy"=$2 WHERE id=$1`, [lc, uA]); ok("ACTIVE→ACKNOWLEDGED");
    const lc2 = await insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 });
    await c.query(`UPDATE alert_incidents SET state='RESOLVED', "resolvedAt"=now(), "resolutionReason"='ok' WHERE id=$1`, [lc2]); ok("ACTIVE→RESOLVED");
    await c.query(`UPDATE alert_incidents SET state='RESOLVED', "resolvedAt"=now(), "resolutionReason"='ok' WHERE id=$1`, [lc]); ok("ACKNOWLEDGED→RESOLVED");
    await expectCode("RESOLVED→ACTIVE", "23514", () => c.query(`UPDATE alert_incidents SET state='ACTIVE', "resolvedAt"=NULL, "resolutionReason"=NULL WHERE id=$1`, [lc2]));
    await expectCode("RESOLVED→ACKNOWLEDGED", "23514", () => c.query(`UPDATE alert_incidents SET state='ACKNOWLEDGED', "acknowledgedAt"=now(), "acknowledgedBy"=$2 WHERE id=$1`, [lc2, uA]));
    const lc3 = await insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 });
    await expectCode("ACKNOWLEDGED→ACTIVE", "23514", () => c.query(`UPDATE alert_incidents SET state='ACTIVE' WHERE id=$1`, [lc]));
    await expectCode("invalid ack timestamp", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, state: "ACKNOWLEDGED", acknowledgedAt: "2000-01-01T00:00:00Z", acknowledgedBy: uA, firstObservedAt: now() }));
    await expectCode("invalid resolution timestamp", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, state: "RESOLVED", resolvedAt: "2000-01-01T00:00:00Z", resolutionReason: "x", firstObservedAt: now() }));
    await expectCode("missing resolution reason", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, state: "RESOLVED", resolvedAt: now() }));
    await expectCode("negative generation", ["23514"], () => insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: -1 }));

    // actor deletion
    const delInc = await insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, projectId: pA, deploymentId: dA, runtimeInstanceId: rA, runtimeGeneration: 0 });
    await c.query(`UPDATE alert_incidents SET state='ACKNOWLEDGED', "acknowledgedAt"=now(), "acknowledgedBy"=$2 WHERE id=$1`, [delInc, uDel]);
    await c.query(`INSERT INTO alert_events (id,"incidentId",type,"actorId") VALUES ($1,$2,'ACKNOWLEDGED',$3)`, [randomUUID(), delInc, uDel]);
    await c.query(`DELETE FROM users WHERE id=$1`, [uDel]);
    const ackAfter = (await c.query(`SELECT state,"acknowledgedBy","acknowledgedAt" FROM alert_incidents WHERE id=$1`, [delInc])).rows[0];
    assert.equal(ackAfter.state, "ACKNOWLEDGED"); assert.equal(ackAfter.acknowledgedBy, null); assert.ok(ackAfter.acknowledgedAt);
    ok("actor deletion preserves ACK state + timestamp (acknowledgedBy SET NULL)");

    // event immutability (DB-enforced append-only since 5.9.7.B scheduler-state migration)
    const evId = randomUUID();
    await c.query(`INSERT INTO alert_events (id,"incidentId",type) VALUES ($1,$2,'OPENED')`, [evId, ctrl]);
    await expectCode("event type mutation rejected", "23514", () => c.query(`UPDATE alert_events SET type='UPDATED' WHERE id=$1`, [evId]));
    await expectCode("event delete rejected", "23514", () => c.query(`DELETE FROM alert_events WHERE id=$1`, [evId]));
    const ev = (await c.query(`SELECT type FROM alert_events WHERE id=$1`, [evId])).rows[0];
    assert.equal(ev.type, "OPENED");
    ok("alert_events are append-only at the DB level (type/delete rejected 23514)");

    // scheduler-state table + rule identity guard (5.9.7.B migration)
    const ruleD = await insertRule(c, { scope: "PLATFORM" });
    const tkey = `t-${randomUUID()}`;
    await c.query(`INSERT INTO alert_evaluation_states (id,"ruleId","targetKey",scope,"nextEvaluateAt") VALUES ($1,$2,$3,'PLATFORM',now())`, [randomUUID(), ruleD, tkey]);
    const es = (await c.query(`SELECT "fencingToken","failureCount","breachStreak","recoveryStreak" FROM alert_evaluation_states WHERE "targetKey"=$1`, [tkey])).rows[0];
    assert.equal(String(es.fencingToken), "0"); assert.equal(es.failureCount, 0); assert.equal(es.breachStreak, 0); assert.equal(es.recoveryStreak, 0);
    ok("eval state defaults (fencing 0, counters 0)");
    await expectCode("platform eval state with workspace rejected", "23514", () => c.query(`INSERT INTO alert_evaluation_states (id,"ruleId","targetKey",scope,"workspaceId","nextEvaluateAt") VALUES ($1,$2,$3,'PLATFORM',$4,now())`, [randomUUID(), ruleD, `t-${randomUUID()}`, wsA]));
    await expectCode("oversized target key rejected", "23514", () => c.query(`INSERT INTO alert_evaluation_states (id,"ruleId","targetKey",scope,"nextEvaluateAt") VALUES ($1,$2,$3,'PLATFORM',now())`, [randomUUID(), ruleD, "x".repeat(513)]));
    await expectCode("rule identity immutable with dependent state", "23514", () => c.query(`UPDATE alert_rules SET scope='WORKSPACE', "workspaceId"=$2 WHERE id=$1`, [ruleD, wsA]));
    ok("scheduler-state CHECKs + rule identity guard enforced");

    // 7. Data bounds
    await expectCode("bad fingerprint", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: "xyz", scope: "WORKSPACE", workspaceId: wsA }));
    await expectCode("occurrence 0", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, occurrenceCount: 0 }));
    await expectCode("oversized metadata", "23514", () => insertIncident(c, { ruleId: ruleA, fingerprint: HEX(), scope: "WORKSPACE", workspaceId: wsA, metadata: { blob: "x".repeat(20000) } }));
    await expectCode("oversized name", "23514", () => insertRule(c, { scope: "PLATFORM", name: "x".repeat(201) }));
    await expectCode("NaN threshold", "23514", () => insertRule(c, { scope: "PLATFORM", threshold: "NaN" }));
    await expectCode("Infinity threshold", "23514", () => insertRule(c, { scope: "PLATFORM", threshold: "Infinity" }));

    console.log(`\nRESULT pass=${pass} fail=${failures.length}`);
    if (failures.length) { for (const f of failures) console.error(" - " + f); process.exitCode = 1; }
  } finally { await c.end(); }
}

main().catch((e) => { console.error("FATAL", e); process.exit(1); });