import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("mounted alert API with real Express middleware and mocked Prisma", async (t) => {
  const disabled = process.env.CLOUDPILOT_ALERT_TEST_DISABLED === "1";
  const dir = await mkdtemp(join(tmpdir(), "cloudpilot-alert-http-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const grantFile = join(dir, "grants");
  Object.assign(process.env, {
    NODE_ENV: "test", LOG_LEVEL: "silent", API_VERSION: "v1",
    DOTENV_CONFIG_QUIET: "true", METRICS_ENABLED: "false",
    DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:1/fixture",
    REDIS_URL: "redis://127.0.0.1:1", AUTO_RECOVERY_ENABLED: "false",
    ALERT_API_ENABLED: String(!disabled), ALERT_PERSISTENCE_ENABLED: "true",
    ALERT_EVALUATION_ENABLED: "false", PLATFORM_MONITORING_OPERATOR_FILE: grantFile,
  });
  const { prisma } = await import("@cloudpilot/database");
  const { hashSecret } = await import("../src/services/session.service.js");
  const [id, userId, sessionId, workspaceId, projectId, foreign, otherId] =
    Array.from({ length: 7 }, () => randomUUID());
  const createdAt = new Date("2026-11-28T10:00:00.000Z");
  const counts = { active: 2, acknowledged: 1, resolved: 3, unresolvedCritical: 1, unresolvedWarning: 2, unresolvedInfo: 0 };
  const incident = { id, scope: "WORKSPACE", projectId, state: "ACTIVE", createdAt };
  const timeline = [{ id, type: "OPENED", createdAt }, { id: otherId, type: "ACKNOWLEDGED", createdAt }];
  let role: string | null = "MEMBER";
  let expiresAt = new Date(Date.now() + 300_000);
  let revokedAt: Date | null = null;
  let dbUnavailable = false;
  let failInsert = false;
  let transactionCount = 0;
  let ackEvents = 0;
  let afterCount = async () => {};
  let afterAck = async () => {};
  let beforeLock = async () => {};
  let state = "ACTIVE";
  let ack = { id, acknowledgedAt: null as Date | null, acknowledgedBy: null as string | null };
  const statements: string[] = [];
  function install<T extends object, K extends keyof T>(target: T, key: K, implementation: unknown) {
    const original = target[key];
    assert.ok(Reflect.set(target, key, implementation));
    t.after(() => { Reflect.set(target, key, original); });
  }
  install(prisma.session, "findUnique", async ({ where }: { where: { tokenHash: string } }) =>
    where.tokenHash === hashSecret("session-fixture")
      ? { id: sessionId, userId, csrfHash: hashSecret("csrf-fixture"), expiresAt, revokedAt } : null);
  let queue = Promise.resolve();
  install(prisma, "$transaction", async (work: (tx: {
    $executeRaw: () => Promise<number>;
    $queryRaw: (query: { text: string; values: unknown[] }) => Promise<unknown>;
  }) => Promise<unknown>) => {
    transactionCount++;
    if (dbUnavailable) throw new Error("private database diagnostic");
    const previous = queue;
    let release!: () => void;
    queue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    const before = { state, ack, ackEvents };
    try {
      return await work({
        $executeRaw: async () => 0,
        $queryRaw: async ({ text, values }: { text: string; values: unknown[] }) => {
          statements.push(text);
          if (text.includes("FROM sessions")) return revokedAt || expiresAt <= new Date() ? [] : [{ activeWorkspaceId: workspaceId }];
          if (text.includes("FROM workspace_members")) return role ? [{ role }] : [];
          if (text.includes("SELECT EXISTS")) return [{ allowed: values.includes(projectId) }];
          if (text.includes("count(*)")) { await afterCount(); return [counts]; }
          if (text.includes("WITH changed")) {
            assert.equal(state, "ACTIVE");
            state = "ACKNOWLEDGED";
            ack = { id, acknowledgedAt: createdAt, acknowledgedBy: userId };
            if (failInsert) throw new Error("private event error");
            ackEvents++;
            await afterAck();
            return [{ ...ack, state }];
          }
          if (text.includes("FOR UPDATE")) {
            await beforeLock();
            return (values.includes(id) && values.includes(workspaceId)) ||
              (values.includes(otherId) && values.includes("PLATFORM")) ? [{ ...ack, state }] : [];
          }
          if (text.includes("FROM alert_events")) return timeline;
          if (text.includes("SELECT i.id AS id")) return values.includes(id) ? [incident] : [];
          if (text.includes("ORDER BY i.")) return values.includes(id) ? [{ ...incident, id: otherId }] : [incident, { ...incident, id: otherId }];
          if (text.includes("JOIN alert_rules")) return values.includes(id) && values.includes(workspaceId) ? [incident] : [];
          if (text.includes("FROM alert_rules")) return values.includes(workspaceId) && !values.includes(foreign) ? [{ id, createdAt }] : [];
          assert.fail("Unexpected SQL: " + text);
        },
      });
    } catch (error) {
      ({ state, ack, ackEvents } = before);
      throw error;
    } finally {
      release();
    }
  });
  const { createApp } = await import("../src/app.js");
  const { redisProducerConnection } = await import("../src/services/queue-producer.js");
  t.after(() => redisProducerConnection.disconnect());
  const server = createApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const request = async (path: string, status: number, options: { post?: boolean; csrf?: boolean; auth?: boolean } = {}) => {
    const headers = new Headers();
    if (options.auth !== false) headers.set("Cookie", "cloudpilot_session=session-fixture; cloudpilot_csrf=csrf-fixture");
    if (options.csrf) headers.set("X-CSRF-Token", "csrf-fixture");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/alerts${path}`, { headers, method: options.post ? "POST" : "GET" });
    const body = await response.json();
    assert.equal(response.status, status, path + " " + JSON.stringify(body));
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return body;
  };
  const ackPath = `/incidents/${id}/acknowledge`;
  const post = { post: true, csrf: true };
  await request("/overview", 401, { auth: false });
  if (disabled) {
    for (const scope of ["", "/platform"]) {
      for (const path of ["/overview", "/incidents", `/incidents/${id}`, `/incidents/${id}/events`, "/rules", `/rules/${id}`]) {
        assert.equal((await request(scope + path, 503)).error.code, "ALERTS_DISABLED");
      }
      assert.equal((await request(scope + ackPath, 503, post)).error.code, "ALERTS_DISABLED");
    }
    assert.equal(transactionCount, 0);
    assert.deepEqual(statements, []);
    return;
  }
  await t.test("sessions, workspace membership and explicit platform grant revalidation", async () => {
    expiresAt = new Date(0);
    await request("/overview", 401);
    expiresAt = new Date(Date.now() + 300_000);
    revokedAt = new Date();
    await request("/overview", 401);
    revokedAt = null;
    role = null;
    await request("/overview", 404);
    role = "ADMIN";
    await request("/platform/overview", 403);
    await writeFile(grantFile, userId);
    assert.deepEqual((await request("/platform/overview", 200)).data.counts, counts);
    afterCount = () => writeFile(grantFile, "");
    await request("/platform/overview", 403);
    afterCount = async () => { role = null; };
    await request("/overview", 404);
    afterCount = async () => {};
    role = "MEMBER";
  });
  await t.test("database projections, historical resources, isolation, ordering and validation", async () => {
    const result = await request(`/overview?projectId=${projectId}&state=ACTIVE&severity=WARNING&category=CPU_HIGH&from=2026-11-28T00:00:00.000Z`, 200);
    assert.deepEqual(result.data, { window: "filtered", counts });
    assert.match(statements.find((sql) => sql.includes("count(*)") && sql.includes("firstObservedAt"))!, /i\.state.*i\.severity/s);
    const first = await request("/incidents?limit=1", 200);
    assert.equal(first.data.items[0].id, id);
    const next = await request(`/incidents?limit=1&cursor=${first.data.nextCursor}`, 200);
    assert.equal(next.data.items[0].id, otherId);
    assert.equal(next.data.nextCursor, null);
    assert.match(statements.find((sql) => sql.includes("ORDER BY i."))!, /i\."createdAt" DESC, i\.id DESC/);
    const detail = await request(`/incidents/${id}`, 200);
    assert.equal(detail.data.id, id);
    assert.equal("metadata" in detail.data, false);
    assert.equal("fingerprint" in detail.data, false);
    assert.deepEqual(await request(`/incidents/${foreign}`, 404), await request(`/incidents/${otherId}`, 404));
    await request(`/incidents?projectId=${foreign}`, 404);
    const events = await request(`/incidents/${id}/events`, 200);
    assert.deepEqual(events.data.items.map((event: { type: string }) => event.type), ["OPENED", "ACKNOWLEDGED"]);
    assert.match(statements.find((sql) => sql.includes("ORDER BY e."))!, /e\."createdAt" ASC, e\.id ASC/);
    await request("/rules", 200);
    await request(`/rules/${id}`, 200);
    await request(`/rules/${foreign}`, 404);
    for (const params of ["limit=0", "limit=101", "limit=1&limit=2", "cursor=abc", "severity=BAD", "state=BAD", "category=BAD", "from=bad", "from=2026-11-29T00:00:00.000Z&to=2026-11-28T00:00:00.000Z"]) {
      assert.equal((await request(`/incidents?${params}`, 400)).error.code, "VALIDATION_ERROR");
    }
  });
  await t.test("acknowledgement permissions, rollback, repeats and resolved state", async () => {
    assert.equal((await request(ackPath, 403, { post: true })).error.code, "CSRF_INVALID");
    assert.equal((await request(ackPath, 403, post)).error.code, "FORBIDDEN");
    role = "OWNER";
    await request("/platform" + ackPath, 403, post);
    const platformAckPath = `/platform/incidents/${otherId}/acknowledge`;
    await writeFile(grantFile, userId);
    await request("/platform" + ackPath, 404, post);
    afterAck = () => writeFile(grantFile, "");
    await request(platformAckPath, 403, post);
    assert.equal(state, "ACTIVE");
    assert.equal(ackEvents, 0);
    afterAck = async () => {};
    failInsert = true;
    const failure = await request(ackPath, 503, post);
    assert.equal(failure.error.code, "ALERTS_UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(failure), /private event error/);
    assert.equal(state, "ACTIVE");
    assert.equal(ackEvents, 0);
    failInsert = false;
    role = "ADMIN";
    const attempts = await Promise.all([request(ackPath, 200, post), request(ackPath, 200, post)]);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(attempts[0].data.acknowledgedBy, userId);
    assert.equal(attempts[0].data.acknowledgedAt, createdAt.toISOString());
    assert.equal(ackEvents, 1);
    beforeLock = async () => { state = "RESOLVED"; };
    assert.equal((await request(ackPath, 409, post)).error.code, "ALERT_RESOLVED");
    assert.equal(ackEvents, 1);
    beforeLock = async () => {};
    dbUnavailable = true;
    const unavailable = await request("/overview", 503);
    assert.equal(unavailable.error.code, "ALERTS_UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(unavailable), /private database diagnostic/);
  });
});
