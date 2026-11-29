import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createAlertPool, PgSqlClient } from "../../src/alerting/pg-client.js";

const connection = new URL(process.env.DATABASE_URL ?? "http://invalid");
const tag = process.env.VALIDATION_CONTAINER_TAG ?? "";
assert.match(tag, /^[a-f0-9]{12}$/);
assert.equal(connection.pathname, "/alert_598a_" + tag);
assert.equal(connection.hostname, "127.0.0.1");
assert.equal(connection.username, "postgres");
assert.ok(Number(connection.port) > 1024 && connection.port !== "5433");
assert.equal(process.env.AUTO_RECOVERY_ENABLED, "false");

const pool = createAlertPool(connection.href);
const sql = new PgSqlClient(pool);
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", timeout: 30_000 }).trim();
let targetContainer: string | undefined;
const deadline = async (check: () => Promise<boolean>) => {
  const limit = Date.now() + 12_000;
  do {
    if (await check()) return;
    await sleep(100);
  } while (Date.now() < limit);
  throw new Error("Timed out waiting for isolated target");
};
let container: string | undefined;
let scheduler: { stop(): Promise<void> } | null = null;

try {
  const [identity] = (await sql.query(
    "SELECT current_database() AS db, current_user AS role, inet_server_port() AS port, current_setting('server_version_num')::int AS version", [],
  )).rows;
  assert.equal(identity?.db, connection.pathname.slice(1));
  assert.equal(identity?.role, "postgres");
  assert.equal(identity?.port, 5432);
  assert.equal(Math.floor(Number(identity?.version) / 10_000), 15);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL', [])).rows[0]?.n, 19);
  Object.assign(process.env, { RUNTIME_ENABLED: "true", HEALTH_PERSISTENCE_ENABLED: "true",
    RUNTIME_TRUSTED_LOCAL_ONLY: "true", BUILD_TRUSTED_REPOSITORIES: "example/alert-physical-test" });
  const { prisma } = await import("@cloudpilot/database");
  try {
    const [apiIdentity] = await prisma.$queryRawUnsafe<{ db: string; role: string; port: number }[]>(
      "SELECT current_database() AS db, current_user AS role, inet_server_port() AS port");
    assert.deepEqual(apiIdentity, { db: identity?.db, role: identity?.role, port: 5432 });
    const { buildOwnershipLabels, generateContainerName } = await import("@cloudpilot/queue");
    const { DockerRuntimeExecutor } = await import("../../src/runtime/docker-runtime-client.js");
    const { runRuntimeHealthCheck, syncRuntimeHealthAfterStart } = await import("../../src/health/runtime-health.js");
    const { createAlertReconciler, startAlertScheduler } = await import("../../src/alerting/runtime.js");
    const { claimLease, findDueTargets } = await import("../../src/alerting/leases.js");
    const workspace = await prisma.workspace.create({ data: { name: "Physical validation", slug: "physical-" + randomUUID() } });
    const project = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Physical validation", slug: "physical" } });
    await prisma.repository.create({ data: { workspaceId: workspace.id, projectId: project.id, provider: "github",
      externalId: randomUUID(), name: "alert-physical-test", fullName: "example/alert-physical-test" } });
    const deployment = await prisma.deployment.create({ data: { workspaceId: workspace.id, projectId: project.id,
      environment: "DEVELOPMENT", triggerSource: "MANUAL", status: "RUNNING" } });
    const scope = { workspaceId: workspace.id, projectId: project.id, deploymentId: deployment.id, runtimeInstanceId: randomUUID() };
    const { runtimeInstanceId: _runtime, ...parent } = scope;
    const build = await prisma.deploymentBuild.create({
      data: { ...parent, sourcePreparationId: randomUUID(), resolvedCommitSha: "a".repeat(40) },
    });
    const labels = buildOwnershipLabels({ ...scope, attempt: 1 });
    targetContainer = generateContainerName({ ...scope, attempt: 1 });
    const socket = createServer();
    await new Promise<void>((resolve, reject) => socket.once("error", reject).listen(0, "127.0.0.1", resolve));
    const reservation = socket.address();
    assert.ok(reservation && typeof reservation === "object");
    const port = reservation.port;
    await new Promise<void>((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
    container = docker("run", "-d", "--pull=never", "--name", targetContainer, "--label", "cloudpilot.validation=598a",
      ...Object.entries(labels).flatMap(([key, value]) => ["--label", key + "=" + value]), "-p", "127.0.0.1:" + port + ":3000",
      "node:22-alpine", "node", "-e", "require('node:http').createServer((_,r)=>r.end('ok')).listen(3000,'0.0.0.0')");
    assert.equal(docker("port", container, "3000/tcp"), "127.0.0.1:" + port);
    const readyAt = new Date();
    await deadline(async () => (await fetch("http://127.0.0.1:" + port + "/health", {
      signal: AbortSignal.timeout(1000),
    }).catch(() => null))?.ok === true);
    const imageId = docker("inspect", "--format", "{{.Image}}", container);
    await prisma.deploymentRuntimeInstance.create({ data: { ...parent, id: scope.runtimeInstanceId,
      buildId: build.id, status: "RUNNING", readyAt, containerId: container,
      imageId, hostPort: port, hostBindingAddress: "127.0.0.1", containerPort: 3000 } });
    const executor = new DockerRuntimeExecutor();
    const inspect = executor.inspectOwnedContainer.bind(executor);
    await syncRuntimeHealthAfterStart(scope, readyAt, inspect);
    const health = { ...scope, generation: 0 };
    const probe = async () => {
      await prisma.deploymentHealthState.updateMany({ where: health, data: { nextCheckAt: new Date() } });
      assert.equal(await runRuntimeHealthCheck(health, randomUUID(), inspect, {
        onEvent(event) { console.log("Health check", event.kind, event.kind === "recorded" ? event.failureReason : ""); },
      }), true);
      return prisma.deploymentHealthCheck.findFirstOrThrow({ where: health, orderBy: { checkedAt: "desc" } });
    };
    assert.equal((await probe()).dockerState, "running");
    const rule = randomUUID(), targetKey = "598a-" + randomUUID();
    await sql.query(`INSERT INTO alert_rules(id,name,scope,"workspaceId","projectId",category,unit,severity,comparison,threshold,
      "recoveryThreshold","windowSeconds","requiredObservations","recoveryObservations",enabled)
      VALUES($1,'Physical project validation','WORKSPACE',$2,$3,'CONTAINER_STOPPED','count','CRITICAL','GT',0.8,0.2,60,1,1,true)`,
    [rule, scope.workspaceId, scope.projectId]);
    await sql.query(`INSERT INTO alert_evaluation_states ("ruleId","targetKey",scope,"workspaceId","projectId","deploymentId",
      "runtimeInstanceId","runtimeGeneration","nextEvaluateAt") VALUES($1,$2,'WORKSPACE',$3,$4,$5,$6,1,now())`,
    [rule, targetKey, scope.workspaceId, scope.projectId, scope.deploymentId, scope.runtimeInstanceId]);
    assert.ok((await findDueTargets(sql, 16)).some((target) => target.targetKey === targetKey));
    const supported = new Set(["CPU_HIGH", "MEMORY_HIGH", "DEPLOYMENT_UNHEALTHY", "CONTAINER_STOPPED", "RECOVERY_FAILED",
      "WORKER_UNAVAILABLE", "POSTGRESQL_UNAVAILABLE", "REDIS_UNAVAILABLE", "MONITORING_DATA_STALE"]);
    await createAlertReconciler(sql, supported)();
    assert.equal((await sql.query('SELECT count(*)::int AS n FROM alert_rules WHERE NOT enabled AND ("workspaceId" IS NULL OR "workspaceId"=$1)',
      [scope.workspaceId])).rows[0]?.n, 11);
    const evaluation = async () => (await sql.query(
      'SELECT "fencingToken","lastEvaluatedAt","failureCount" FROM alert_evaluation_states WHERE "targetKey"=$1', [targetKey],
    )).rows[0];
    const unclaimed = await evaluation();
    assert.deepEqual(unclaimed, { fencingToken: "0", lastEvaluatedAt: null, failureCount: 0 });
    await assert.rejects(claimLease(sql, targetKey, "worker-" + randomUUID(), 10_000), { code: "22P02" });
    assert.deepEqual(await evaluation(), unclaimed);
    console.log("PASS regression reproduces the old worker label rejection and unchanged target");
    const tickAfter = async (token: bigint) => deadline(async () => {
      const row = await evaluation();
      return BigInt(String(row?.fencingToken)) > token && !!row?.lastEvaluatedAt && row.failureCount === 0;
    });
    scheduler = startAlertScheduler({
      env: { ...process.env, ALERT_PERSISTENCE_ENABLED: "true", ALERT_EVALUATION_ENABLED: "true",
        ALERT_PROVISION_DEFAULTS: "true", ALERT_SCHEDULER_INTERVAL_MS: "1000", ALERT_SCHEDULER_LEASE_MS: "10000" },
      logger: { info() {}, warn(message, fields) { console.log(message, fields); }, error(message, fields) { console.log(message, fields); } },
    });
    assert.ok(scheduler);
    await tickAfter(0n);
    const incidentRows = async () => (await sql.query('SELECT id,state FROM alert_incidents WHERE "ruleId"=$1', [rule])).rows;
    assert.deepEqual(await incidentRows(), []);
    console.log("PASS project-scoped target discovered, claimed and evaluated with healthy physical container");
    const token = BigInt(String((await evaluation())?.fencingToken));
    docker("stop", "-t", "2", container);
    const stopped = await probe();
    assert.equal(stopped.dockerState, "exited");
    assert.equal(stopped.dockerResult, "FAILED");
    await tickAfter(token);
    await deadline(async () => (await incidentRows())[0]?.state === "ACTIVE");
    await tickAfter(BigInt(String((await evaluation())?.fencingToken)));
    assert.equal((await incidentRows()).length, 1);
    const incident = (await incidentRows())[0]?.id;
    console.log("PASS physical stop recorded by owned-runtime health probe; one unresolved alert across multiple ticks");
    const recoverToken = BigInt(String((await evaluation())?.fencingToken));
    docker("start", container);
    await deadline(async () => (await fetch("http://127.0.0.1:" + port + "/health", {
      signal: AbortSignal.timeout(1000),
    }).catch(() => null))?.ok === true);
    assert.equal((await probe()).dockerResult, "PASSED");
    await tickAfter(recoverToken);
    await deadline(async () => (await incidentRows())[0]?.state === "RESOLVED");
    const events = (await sql.query('SELECT type FROM alert_events WHERE "incidentId"=$1 ORDER BY "createdAt",id',[incident])).rows;
    assert.deepEqual(events.map(({ type }) => type), ["OPENED", "RESOLVED"]);
    console.log("PASS physical restart and fresh owned-runtime probe resolved the same incident with one event per transition");
  } finally {
    await scheduler?.stop();
    await prisma.$disconnect();
  }
} finally {
  if (container && docker("inspect", "--format", "{{.Name}} {{index .Config.Labels \"cloudpilot.validation\"}}", container) === "/" + targetContainer + " 598a") {
    docker("rm", "-f", container);
  }
  await pool.end();
}
