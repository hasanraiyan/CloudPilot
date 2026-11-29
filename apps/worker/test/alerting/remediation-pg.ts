import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { createAlertPool, PgSqlClient, PgTransactionRunner } from "../../src/alerting/pg-client.js";
import { claimLease, findDueTargets } from "../../src/alerting/leases.js";

const url = process.env.DATABASE_URL;
const expected = process.env.VALIDATION_DB;
if (!url || !expected || !/^alert_e1_[a-f0-9]{12}$/.test(expected)) throw new Error("Disposable E.1 database required");
const address = new URL(url);
assert.equal(address.hostname, "127.0.0.1");
assert.ok(Number(address.port) > 1024 && address.port !== "5433");
assert.equal(address.pathname, "/" + expected);
assert.equal(address.username, "validator_" + expected.slice("alert_e1_".length));
const pool = createAlertPool(url);
const sql = new PgSqlClient(pool);
const schedulers: { stop(): Promise<void> }[] = [];
let value = 180;
let lag = 10;
let calls = 0;
const source = createServer((req, res) => {
  calls++;
  const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
  const expression = parsed.searchParams.get("query") ?? "";
  const time = Number(parsed.searchParams.get("time"));
  const observed = time - lag / 1000;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ status: "success", data: { result: [{ value: [
    time, String(expression.startsWith("min(timestamp(") ? observed : value),
  ] }] } }));
});
const waitFor = async (predicate: () => Promise<boolean>) => {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(25);
  }
  throw new Error("Timed out waiting for scheduler state");
};

try {
  const result = await sql.query(
    "SELECT current_database() AS db, current_user AS usr, current_setting('server_version_num')::int AS version, inet_server_port() AS port",
    [],
  );
  const identity = result.rows[0];
  assert.equal(identity?.db, expected);
  assert.equal(identity?.usr, address.username);
  assert.ok(Number(identity?.version) >= 150000 && Number(identity?.version) < 160000);
  assert.equal(identity?.port, 5432);
  const { createAlertReconciler, startAlertScheduler } = await import("../../src/alerting/runtime.js");
  const { HttpPrometheusSource } = await import("../../src/alerting/prometheus-source.js");
  const { prisma } = await import("@cloudpilot/database");
  try {
    const reconcileA = createAlertReconciler(sql, new Set(["MONITORING_DATA_STALE"]));
    const reconcileB = createAlertReconciler(sql, new Set(["MONITORING_DATA_STALE"]));
    await Promise.all([reconcileA(), reconcileB()]);
    const rules = await sql.query("SELECT id, enabled FROM alert_rules WHERE category='MONITORING_DATA_STALE'", []);
    assert.equal(rules.rows.length, 1);
    assert.equal(rules.rows[0]?.enabled, false);
    assert.equal((await sql.query("SELECT id FROM alert_evaluation_states", [])).rows.length, 0);
    await sql.query("UPDATE alert_rules SET enabled=true WHERE id=$1", [rules.rows[0]?.id]);
    await Promise.all([reconcileA(), reconcileB()]);
    const targets = await sql.query('SELECT "targetKey" FROM alert_evaluation_states', []);
    assert.equal(targets.rows.length, 1);
    const targetKey = String(targets.rows[0]?.targetKey);
    console.log("PASS concurrent inactive rule and opt-in target provisioning");

    await new Promise<void>((resolve, reject) => source.once("error", reject).listen(0, "127.0.0.1", resolve));
    const info = source.address();
    assert.ok(info && typeof info === "object");
    const base = "http://127.0.0.1:" + info.port;
    const env = {
      DATABASE_URL: url, PROMETHEUS_BASE_URL: base, AUTO_RECOVERY_ENABLED: "false",
      ALERT_PERSISTENCE_ENABLED: "true", ALERT_EVALUATION_ENABLED: "true",
      ALERT_SCHEDULER_INTERVAL_MS: "1000", ALERT_SCHEDULER_LEASE_MS: "5000",
    };
    const logger = { info() {}, warn() {}, error() {} };
    function start() {
      const scheduler = startAlertScheduler({ env, logger, ownerId: randomUUID() });
      assert.ok(scheduler);
      schedulers.push(scheduler);
      return scheduler;
    }
    const state = async () => (await sql.query(
      'SELECT "breachStreak", "lastObservationKey", "nextEvaluateAt", "leaseOwnerId" FROM alert_evaluation_states WHERE "targetKey"=$1',
      [targetKey],
    )).rows[0];
    const a = start();
    await waitFor(async () => (await state())?.breachStreak === 1);
    await a.stop();
    assert.equal((await sql.query("SELECT id FROM alert_incidents", [])).rows.length, 0);
    assert.equal(await claimLease(sql, targetKey, randomUUID(), 5000), null);
    const b = start();
    const c = start();
    await waitFor(async () => (await sql.query("SELECT id FROM alert_incidents WHERE state='ACTIVE'", [])).rows.length === 1);
    assert.ok(calls >= 6);
    console.log("PASS automatic ticks, lease due-time exclusion, durable restart and sustained opening");
    await Promise.all([b.stop(), c.stop()]);
    const before = await state();
    const occurrences = (await sql.query('SELECT "occurrenceCount" FROM alert_incidents', [])).rows[0]?.occurrenceCount;
    lag = 12_000;
    const older = start();
    await waitFor(async () => {
      const newerState = await state();
      return newerState?.nextEvaluateAt instanceof Date && before?.nextEvaluateAt instanceof Date &&
        newerState.nextEvaluateAt > before.nextEvaluateAt;
    });
    await older.stop();
    assert.equal((await state())?.lastObservationKey, before?.lastObservationKey);
    assert.equal((await sql.query('SELECT "occurrenceCount" FROM alert_incidents', [])).rows[0]?.occurrenceCount, occurrences);
    console.log("PASS older reads preserve the observation watermark and occurrence count");
    lag = 10;
    value = 30;
    const recovery = start();
    await waitFor(async () => (await sql.query("SELECT id FROM alert_incidents WHERE state='RESOLVED'", [])).rows.length === 1);
    await recovery.stop();
    assert.deepEqual((await sql.query('SELECT type FROM alert_events ORDER BY "createdAt"', [])).rows.map((row) => row.type), ["OPENED", "RESOLVED"]);
    console.log("PASS sustained recovery and one event per transition");
    const [ws, project, deployment, user, build, runtime, replacement, rule] = Array.from({ length: 8 }, randomUUID);
    await sql.query('INSERT INTO workspaces(id,name,slug,"updatedAt") VALUES($1,$2,$2,now())', [ws, "e1-" + ws]);
    await sql.query('INSERT INTO users(id,email,"updatedAt") VALUES($1,$2,now())', [user, user + "@example.invalid"]);
    await sql.query('INSERT INTO projects(id,"workspaceId",name,slug,"updatedAt") VALUES($1,$2,$3,$3,now())', [project, ws, "e1-" + project]);
    await sql.query(`INSERT INTO deployments(id,"workspaceId","projectId",environment,status,"triggeredByUserId","updatedAt")
      VALUES($1,$2,$3,'PRODUCTION','RUNNING',$4,now())`, [deployment, ws, project, user]);
    await sql.query(`INSERT INTO deployment_builds(id,"workspaceId","projectId","deploymentId","sourcePreparationId","resolvedCommitSha","updatedAt")
      VALUES($1,$2,$3,$4,$5,$6,now())`, [build, ws, project, deployment, randomUUID(), "a".repeat(40)]);
    const createRuntime = (id: string, attempt: number) => sql.query(
      `INSERT INTO deployment_runtime_instances(id,"workspaceId","projectId","deploymentId","buildId","runtimeAttempt","updatedAt")
       VALUES($1,$2,$3,$4,$5,$6,now())`, [id, ws, project, deployment, build, attempt]);
    await createRuntime(runtime!, 1);
    await sql.query(`INSERT INTO alert_rules(id,name,scope,"workspaceId","projectId",category,unit,severity,comparison,threshold,
      "windowSeconds","requiredObservations","recoveryObservations",enabled)
      VALUES($1,'Generation fixture','WORKSPACE',$2,$3,'CPU_HIGH','percentage','WARNING','GT',80,60,3,3,true)`, [rule, ws, project]);
    const installTarget = (id: unknown, key: string) => sql.query(
      `INSERT INTO alert_evaluation_states("ruleId","targetKey",scope,"workspaceId","projectId","deploymentId",
        "runtimeInstanceId","runtimeGeneration","nextEvaluateAt") VALUES($1,$2,'WORKSPACE',$3,$4,$5,$6,1,now())`,
      [id, key, ws, project, deployment, runtime]);
    const mismatch = "e1-mismatched-scope";
    await installTarget(rules.rows[0]?.id, mismatch);
    assert.ok(!(await findDueTargets(sql, 64)).some((target) => target.targetKey === mismatch));
    console.log("PASS mismatched platform rule excluded from workspace discovery");
    const key = "e1-superseded-runtime";
    await installTarget(rule, key);
    const lease = await claimLease(sql, key, user!, 5_000);
    assert.ok(lease);
    await createRuntime(replacement!, 2);
    const { persistDecision, RuleChangedError } = await import("../../src/alerting/persistence.js");
    const runner = new PgTransactionRunner(pool);
    await assert.rejects(runner.run((tx) => persistDecision(tx, {
      targetKey: key, ...lease, ownerId: user!, ruleId: rule!, scope: "WORKSPACE", workspaceId: ws!,
      projectId: project!, deploymentId: deployment!, runtimeInstanceId: runtime!, runtimeGeneration: 1,
      category: "CPU_HIGH", unit: "percentage", severity: "WARNING", fingerprint: "a".repeat(64),
      decision: { kind: "OPEN", value: 90 },
      nextState: { breachStreak: 3, recoveryStreak: 0, lastObservationMs: Date.now() - 10, lastValue: 90, identityKey: null },
      counted: 3, intervalMs: 1000,
    })), RuleChangedError);
    assert.equal((await sql.query("SELECT id FROM alert_incidents WHERE \"ruleId\"=$1", [rule])).rows.length, 0);
    console.log("PASS replacement runtime fences old deployment writes");
    const { HttpObservationSource, createDeploymentRegistryFromDb, RuntimeHealthSignalCollector } =
      await import("../../src/alerting/deployment-signals.js");
    const containerId = "c".repeat(64);
    await sql.query('UPDATE deployment_runtime_instances SET "containerId"=$2,status=\'RUNNING\' WHERE id=$1', [replacement, containerId]);
    await sql.query(`INSERT INTO deployment_health_states ("workspaceId","projectId","deploymentId","runtimeInstanceId",
      "generation",status,"lastCheckedAt") VALUES($1,$2,$3,$4,0,'UNHEALTHY',statement_timestamp() AT TIME ZONE 'UTC')`, [ws, project, deployment, replacement]);
    const fixtureTime = Date.now() - 250;
    const token = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
    const fixture = {
      workspaceId: ws, projectId: project, deploymentId: deployment, runtimeInstanceId: replacement, attempt: 2,
      containerId, collectorIncarnation: randomUUID(), assignmentIncarnation: randomUUID(),
      dockerStartedAt: new Date(fixtureTime - 60_000).toISOString(), success: true,
      values: { running: 1, usage: 900, limit: 1000, utilization: 0.9 },
    };
    const collector = createServer((req, res) => {
      if (req.headers.authorization !== "Bearer " + token) { res.writeHead(401).end(); return; }
      const latest = { ...fixture, sequence: 2, collectedAtMs: fixtureTime, cpuNs: 900_000_000 };
      const rows = req.url?.startsWith("/internal/docker-history/")
        ? [{ ...latest, sequence: 1, collectedAtMs: fixtureTime - 1000, cpuNs: 0 }, latest] : [latest];
      res.end(JSON.stringify(rows));
    });
    try {
      await new Promise<void>((resolve, reject) => collector.once("error", reject).listen(0, "127.0.0.1", resolve));
      const listener = collector.address();
      assert.ok(listener && typeof listener === "object");
      const registry = createDeploymentRegistryFromDb(new HttpObservationSource(token, listener.port), sql);
      const input = { runtimeInstanceId: replacement!, nowMs: Date.now(), windowMs: 10_000,
        scope: { workspaceId: ws!, projectId: project!, deploymentId: deployment! } };
      assert.equal((await registry.get("CPU_HIGH")?.collect(input))?.observations.at(-1)?.value, 90);
      assert.equal((await registry.get("MEMORY_HIGH")?.collect(input))?.observations.at(-1)?.value, 0.9);
      assert.equal((await registry.get("MEMORY_HIGH")?.collect({ ...input, runtimeInstanceId: runtime! }))?.available, false);
      assert.equal((await new RuntimeHealthSignalCollector("DEPLOYMENT_UNHEALTHY", sql).collect(input)).observations.at(-1)?.value, 1);
      console.log("PASS authenticated CPU and memory fixtures and current runtime health");
    } finally {
      collector.closeAllConnections();
      collector.close();
    }
    const oversized = createServer((_req, res) => { res.write("x".repeat(70_000)); res.end(); });
    try {
      await new Promise<void>((resolve, reject) => oversized.once("error", reject).listen(0, "127.0.0.1", resolve));
      const bound = oversized.address();
      assert.ok(bound && typeof bound === "object");
      assert.equal(await new HttpPrometheusSource("http://127.0.0.1:" + bound.port).query("fixture"), null);
      console.log("PASS bounded streamed Prometheus response");
    } finally {
      oversized.closeAllConnections();
      oversized.close();
    }
  } finally {
    await Promise.allSettled(schedulers.map((scheduler) => scheduler.stop()));
    await prisma.$disconnect();
  }
} finally {
  source.closeAllConnections();
  source.close();
  await pool.end();
}

