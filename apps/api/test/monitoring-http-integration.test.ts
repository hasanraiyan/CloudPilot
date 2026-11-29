import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

const workspace = "11111111-1111-4111-8111-111111111111";
const foreign = "22222222-2222-4222-8222-222222222222";
const user = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const project = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const deployment = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const runtime = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const collector = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const containerId = "b".repeat(64);
const cookie = "cloudpilot_session=isolated-session";
const base = "/api/v1/monitoring/platform";
const metrics = `/api/v1/projects/${project}/deployments/${deployment}/monitoring`;
const memory = "infra.container_memory_bytes";

test("mounted app authenticates sessions and revalidates deployment and platform data release", async (t) => {
  const dir = await mkdtemp(join(process.cwd(), ".phase-e-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const grants = join(dir, "operators");
  const tokens = join(dir, "collector-token");
  await writeFile(tokens, "x".repeat(43), "utf8");
  Object.assign(process.env, {
    NODE_ENV: "test", DOTENV_CONFIG_QUIET: "true", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:1/fixture",
    REDIS_URL: "redis://127.0.0.1:1", METRICS_ENABLED: "false", AUTO_RECOVERY_ENABLED: "false",
    MONITORING_API_ENABLED: "true", MONITORING_HISTORY_ENABLED: "true", PLATFORM_MONITORING_ENABLED: "true",
    PLATFORM_MONITORING_OPERATOR_FILE: grants, CLOUDPILOT_INFRA_OBSERVATION_TOKEN_FILE: tokens,
    PROMETHEUS_BASE_URL: "http://127.0.0.1:1", PROMETHEUS_QUERY_TIMEOUT_MS: "500",
  });
  const { prisma } = await import("@cloudpilot/database");
  const { hashSecret } = await import("../src/services/session.service.js");
  const network = globalThis.fetch;
  let role: "MEMBER" | "OWNER" | "ADMIN" | null = "MEMBER";
  let workspaceId = workspace;
  let expiresAt = new Date(Date.now() + 60_000);
  let revokedAt: Date | null = null;
  let superseded = false;
  let onCollector: () => void = () => {};
  let onPrometheus: () => Promise<void> = async () => {};
  let promoted = 0;
  let collected = 0;
  let blockedRequests = 0;
  const row = {
    workspaceId: workspace, projectId: project, deploymentId: deployment, id: runtime,
    runtimeAttempt: 1, status: "RUNNING", containerId, containerName: "/fixture-container",
    startedAt: new Date(Date.now() - 60_000), createdAt: new Date(Date.now() - 60_000),
  };
  const session = { userId: user, id: "session-id", csrfHash: "fixture", expiresAt, revokedAt };
  function install(delegate: object, method: string, impl: (...args: any[]) => Promise<unknown>) {
    const original = Reflect.get(delegate, method);
    assert.equal(typeof original, "function");
    assert.ok(Reflect.set(delegate, method, impl));
    assert.equal(Reflect.get(delegate, method), impl);
    t.after(() => { Reflect.set(delegate, method, original); });
  }
  install(prisma.session, "findUnique", async ({ where }) => where.tokenHash === hashSecret("isolated-session")
    ? { ...session, expiresAt, revokedAt } : null);
  install(prisma.session, "findFirst", async ({ where }) => where.id === session.id && where.userId === user &&
    revokedAt === null && expiresAt > new Date() ? { ...session, activeWorkspaceId: workspaceId } : null);
  install(prisma.workspaceMember, "findUnique", async ({ where }) =>
    where.workspaceId_userId.workspaceId === workspace && where.workspaceId_userId.userId === user && role ? { role } : null);
  install(prisma.project, "findFirst", async ({ where }) => where.id === project && where.workspaceId === workspace ? { id: project } : null);
  install(prisma.deployment, "findFirst", async ({ where }) => where.id === deployment &&
    where.projectId === project && where.workspaceId === workspace ? { id: deployment } : null);
  install(prisma.deploymentRuntimeInstance, "findFirst", async ({ where }) =>
    where.runtimeAttempt && typeof where.runtimeAttempt === "object" ? (superseded ? { id: foreign } : null) : row);
  for (const delegate of [prisma.session, prisma.workspaceMember, prisma.project, prisma.deployment, prisma.deploymentRuntimeInstance]) {
    for (const method of ["create", "update", "updateMany", "delete", "deleteMany", "upsert"]) {
      install(delegate, method, async () => {
        blockedRequests++;
        throw new Error("Unexpected write");
      });
    }
  }
  const observe = (sequence: number, time: number) => ({
    workspaceId: workspace, projectId: project, deploymentId: deployment, runtimeInstanceId: runtime,
    attempt: 1, containerId, containerName: row.containerName, dockerStartedAt: row.startedAt.toISOString(),
    slot: 1, assignmentIncarnation: runtime, collectorIncarnation: collector, collectedAtMs: time, sequence,
    success: true, values: { running: 1, usage: 25, limit: 100, utilization: 0.25 },
  });
  const fixtureNow = Date.now();
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === "http://127.0.0.1:9470") {
      collected++;
      assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${"x".repeat(43)}`);
      onCollector();
      if (url.pathname === "/internal/docker-observations") return Response.json([observe(collected, Date.now() - 200 + collected)]);
      assert.ok(url.pathname.startsWith(`/internal/docker-history/${runtime}/`));
      return Response.json([
        { ...observe(1, fixtureNow - 25_000), cpuNs: 0 },
        { ...observe(2, fixtureNow - 15_000), cpuNs: 15_000_000_000 },
      ]);
    }
    if (url.origin === "http://127.0.0.1:1" && url.pathname === "/api/v1/query") {
      promoted++;
      await onPrometheus();
      const time = Number(url.searchParams.get("time"));
      return Response.json({ status: "success", data: {
        resultType: "vector", result: [{ metric: { job: "cloudpilot-api", instance: "private:5000" }, value: [time, "1"] }],
      } });
    }
    blockedRequests++;
    throw new Error("Unexpected upstream destination");
  });

  const { createApp } = await import("../src/app.js");
  const { redisProducerConnection } = await import("../src/services/queue-producer.js");
  t.after(() => redisProducerConnection.disconnect());
  const server = createApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const get = async (path: string, token = cookie) => {
    const result = await network(`http://127.0.0.1:${address.port}${path}`, {
      headers: { Cookie: token, "X-Workspace-Role": "OWNER", "X-Workspace-Id": foreign },
      signal: AbortSignal.timeout(2500),
    });
    return { status: result.status, body: await result.json() };
  };
  const current = `${metrics}/current?metric=${memory}`;
  const history = `${metrics}/history?metric=infra.container_cpu_ratio&startMs=${fixtureNow - 30_000}&endMs=${fixtureNow}`;
  const overview = `${base}/overview`;
  assert.equal((await get(current, "")).status, 401);
  assert.equal((await get(overview, "cloudpilot_session=invalid")).status, 401);
  expiresAt = new Date(0);
  assert.equal((await get(overview)).status, 401);
  expiresAt = new Date(Date.now() + 60_000);
  revokedAt = new Date();
  assert.equal((await get(current)).status, 401);
  revokedAt = null;
  for (const grantRole of ["MEMBER", "OWNER", "ADMIN"] as const) {
    role = grantRole;
    assert.equal((await get(overview)).status, 403);
  }
  for (const contents of [`${user}\ninvalid`, "x".repeat(4097)]) {
    await writeFile(grants, contents);
    assert.equal((await get(overview)).status, 403);
  }
  await rm(grants);
  await mkdir(grants);
  assert.equal((await get(overview)).status, 403);
  await rm(grants, { recursive: true });
  assert.equal(promoted + collected, 0);

  const unknown = await get(current.replace(deployment, foreign));
  workspaceId = foreign;
  assert.deepEqual(await get(current), unknown);
  assert.equal(unknown.status, 404);
  assert.equal(collected, 0);
  workspaceId = workspace;
  const result = await get(current);
  assert.equal(result.status, 200);
  assert.equal(result.body.data.segments[0].points[0].value, 25);
  assert.equal((await get(`${metrics}/overview`)).body.data.availability, "available");
  const cpu = (await get(history)).body.data;
  assert.equal(cpu.unit, "percentage");
  assert.deepEqual(cpu.segments[0].points.map((point: { value: number }) => point.value), [null, 150]);
  assert.ok(!JSON.stringify([result.body, cpu]).includes(containerId));
  onCollector = () => { role = null; };
  assert.deepEqual(await get(current), unknown);
  role = "MEMBER";
  onCollector = () => { superseded = true; };
  assert.equal((await get(history)).body.error.code, "MONITORING_RUNTIME_MISSING");
  superseded = false;
  onCollector = () => {};

  await writeFile(grants, user);
  for (const [group, id] of [
    ["overview", undefined], ["api", "app.in_flight"], ["workers", "worker.stalls"], ["queues", "queue.jobs"],
    ["postgresql", "infra.postgres_connections"], ["redis", "infra.redis_connected_clients"],
    ["health-recovery", "recovery.attempts_total"],
  ]) {
    const result = await get(`${base}/${group}${id ? `?metric=${id}` : ""}`);
    assert.equal(result.status, 200);
    assert.equal(result.body.data.group, group);
    assert.ok(!JSON.stringify(result.body).includes("private:5000"));
  }
  const before = promoted;
  const unsupported = (await get(`${base}/api?metric=infra.container_running`)).body.data.metrics[0];
  assert.equal(unsupported.availability, "unsupported");
  assert.equal(promoted, before);
  onPrometheus = async () => { await rm(grants); };
  assert.equal((await get(overview)).status, 403);
  assert.equal(promoted - before, 1);
  await writeFile(grants, user);
  onPrometheus = async () => { expiresAt = new Date(0); };
  assert.equal((await get(`${base}/api?metric=app.in_flight`)).status, 403);
  expiresAt = new Date(Date.now() + 60_000);

  let arrivals = 0;
  let admitted!: () => void;
  let release!: () => void;
  const allAdmitted = new Promise<void>((resolve) => { admitted = resolve; });
  const hold = new Promise<void>((resolve) => { release = resolve; });
  onPrometheus = async () => {
    if (++arrivals === 4) admitted();
    await hold;
  };
  const requests = Array.from({ length: 4 }, () => get(`${base}/api?metric=app.in_flight`));
  const completed = Promise.all(requests);
  try {
    await Promise.race([allAdmitted, completed.then(() => { throw new Error("Expected four admitted requests"); })]);
    const busy = await get(`${base}/api?metric=app.in_flight`);
    assert.equal(busy.status, 503);
    assert.equal(busy.body.error.code, "MONITORING_BUSY");
    assert.equal(arrivals, 4);
  } finally {
    release();
    const responses = await completed;
    assert.ok(responses.every((result) => result.status === 200));
  }
  assert.equal(blockedRequests, 0);
});
