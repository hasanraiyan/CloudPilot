import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import express, { type ErrorRequestHandler } from "express";
import { loadMonitoringConfig } from "../src/monitoring/config.js";
import { createPlatformMonitoringRouter, platformQueryLimits } from "../src/monitoring/platform-monitoring-router.js";
import { platformOperatorCheck } from "../src/monitoring/platform-operator.js";
import { PrometheusClient } from "../src/monitoring/prometheus-client.js";
import { ApiError } from "../src/utils/api-error.js";
import { errorResponse } from "../src/utils/api-response.js";

const user = "11111111-1111-4111-8111-111111111111";
const now = 1_700_000_000_000;
const instant = (series: unknown[]) => Response.json({ status: "success", data: { resultType: "vector", result: series } });
const sample = (value: string, metric = {}) => ({ metric, value: [now / 1000, value] });

async function fixture(t: TestContext, resolve: typeof fetch, options: { enabled?: boolean; grant?: boolean; responseBytes?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "cloudpilot-platform-test-"));
  const path = join(dir, "operators");
  const grant = (value: string) => writeFile(path, value, "utf8");
  await grant(options.grant === false ? "" : user);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const operator = platformOperatorCheck(path);
  const config = platformQueryLimits(loadMonitoringConfig({
    MONITORING_API_ENABLED: "true", PROMETHEUS_QUERY_TIMEOUT_MS: "100",
    PROMETHEUS_MAX_RESPONSE_BYTES: options.responseBytes,
    PROMETHEUS_MAX_POINTS: "11000", PROMETHEUS_MAX_SERIES: "10000",
  }));
  let fetches = 0;
  const client = new PrometheusClient(config, async (input, init) => {
    fetches++;
    return resolve(input, init);
  });
  const app = express();
  app.use("/api/v1/monitoring", createPlatformMonitoringRouter({
    authenticate(req, _res, next) {
      if (req.get("Cookie") === "fixture=valid") {
        req.sessionId = "session";
        req.userId = user;
      }
      next();
    },
    async authorize(sessionId, userId) {
      return sessionId === "session" && await operator(userId);
    },
    query: client.query.bind(client),
    config, enabled: options.enabled ?? true, clock: () => now,
  }));
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof ApiError) res.status(error.statusCode).json(errorResponse(error.code, error.message));
    else res.status(500).json(errorResponse("INTERNAL_ERROR", "An unexpected error occurred."));
  };
  app.use(errors);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  async function get(path: string, authenticate = true, role = "MEMBER") {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/monitoring/platform/${path}`, {
      headers: { ...(authenticate ? { Cookie: "fixture=valid" } : {}), "X-Workspace-Role": role },
      signal: AbortSignal.timeout(2000),
    });
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    return { status: response.status, body: await response.json() };
  }
  return { get, grant, fetches: () => fetches, operator, config };
}

test("requires a session and explicit grant; workspace roles and disabled access cannot query", async (t) => {
  const f = await fixture(t, async () => instant([]), { grant: false });
  assert.equal((await f.get("overview", false)).status, 401);
  for (const role of ["MEMBER", "ADMIN", "OWNER"]) assert.equal((await f.get("overview", true, role)).status, 403);
  await f.grant(`${user}\ninvalid`);
  assert.equal((await f.get("overview")).status, 403);
  await f.grant("x".repeat(4097));
  assert.equal(await f.operator(user), false);
  assert.equal(f.fetches(), 0);
  const disabled = await fixture(t, async () => instant([]), { enabled: false });
  assert.equal((await disabled.get("overview")).body.error.code, "MONITORING_DISABLED");
  assert.equal(disabled.fetches(), 0);
  assert.equal(loadMonitoringConfig({}).platformEnabled, false);
});

test("overview fan-out is fixed and explicit revocation during retrieval suppresses output", async (t) => {
  const allowed = await fixture(t, async () => instant([sample("1", { job: "cloudpilot-api", instance: "secret.example:1234", token: "secret" })]));
  const overview = await allowed.get("overview");
  assert.equal(overview.body.data.metrics.length, 6);
  assert.equal(allowed.fetches(), 6);
  assert.ok(!JSON.stringify(overview.body).includes("secret"));
  let revoke = async () => {};
  const revoked = await fixture(t, async () => {
    await revoke();
    return instant([sample("1")]);
  });
  revoke = () => revoked.grant("");
  assert.equal((await revoked.get("overview")).status, 403);
  assert.equal(revoked.fetches(), 1);
});

test("denies injection, unrelated filters, invalid ranges and deployment metrics before upstream", async (t) => {
  const f = await fixture(t, async () => instant([]));
  for (const suffix of [
    "api?metric=app.request_rate&route=%22%7D",
    "api?metric=app.request_rate&query=up",
    "api?metric=app.latency_p50&queue=runtime",
    "workers?metric=worker.jobs_total&jobType=arbitrary",
    `api?metric=app.request_rate&startMs=${now - 1_000_000_000}&endMs=${now}&stepSeconds=15`,
    `api?metric=app.request_rate&startMs=${now - 100_000_000}&endMs=${now}&stepSeconds=15`,
    `api?metric=app.request_rate&startMs=${now}&endMs=${now + 1}&stepSeconds=15`,
  ]) assert.equal((await f.get(suffix)).status, 400);
  assert.equal((await f.get("api?metric=infra.container_running")).body.data.metrics[0].availability, "unsupported");
  assert.equal(f.fetches(), 0);
  assert.equal(f.config.maxPoints, 1000);
  assert.equal(f.config.maxSeries, 100);
});

test("preserves idle zero, ratio and latency units, without exposing raw labels", async (t) => {
  const f = await fixture(t, async (input) => {
    const expr = new URL(String(input)).searchParams.get("query")!;
    const value = expr.includes("histogram_quantile") ? "50" : expr.includes("status=~") ? "0.25" : "0";
    return instant([sample(value, { route: "/api/v1/projects/:projectId", instance: "internal:9090", slot: "3" })]);
  });
  for (const [id, unit, value] of [["app.request_rate", "requests_per_second", 0], ["app.error_rate", "ratio", 0.25],
    ["app.latency_p99", "milliseconds", 50]]) {
    const metric = (await f.get(`api?metric=${id}`)).body.data.metrics[0];
    assert.equal(metric.unit, unit);
    assert.equal(metric.availability, "available");
    assert.deepEqual(metric.series[0], {
      labels: { route: "/api/v1/projects/:projectId" }, points: [{ evaluationTimestampMs: now, value }],
    });
  }
});

test("queue freshness distinguishes stale retained data and available zero", async (t) => {
  let stale = true;
  const f = await fixture(t, async (input) => {
    const expr = new URL(String(input)).searchParams.get("query")!;
    if (expr.includes("cloudpilot_queue_jobs")) {
      assert.match(expr, /state="waiting-children"/);
      assert.match(expr, /cloudpilot_queue_collection_success/);
      return instant(stale ? [] : [sample("0", { queue: "runtime", state: "waiting-children" })]);
    }
    return instant([sample(stale ? "60" : "1")]);
  });
  const path = "queues?metric=queue.jobs&state=waiting-children";
  const first = (await f.get(path)).body.data.metrics[0];
  assert.equal(first.availability, "stale");
  assert.deepEqual(first.series, []);
  stale = false;
  const second = (await f.get(path)).body.data.metrics[0];
  assert.equal(second.availability, "available");
  assert.equal(second.freshness.collectionAgeSeconds, 1);
  assert.equal(second.series[0].points[0].value, 0);
});

test("normalizes missing, malformed, oversized, timeout and unavailable upstream responses", async (t) => {
  const f = await fixture(t, async (input, options) => {
    const expression = new URL(String(input)).searchParams.get("query")!;
    if (expression.includes("in_flight")) return instant([]);
    if (expression.includes("0.5,")) return Response.json(null);
    if (expression.includes("0.95,")) return new Response("x".repeat(1030));
    if (expression.includes("0.99,")) {
      await new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(options.signal?.reason)));
    }
    return new Response("private upstream error", { status: 503 });
  }, { responseBytes: "1024" });
  for (const [id, status] of [["app.in_flight", "empty"], ["app.latency_p50", "unavailable"],
    ["app.latency_p95", "unavailable"], ["app.latency_p99", "timeout"], ["app.request_rate", "unavailable"]]) {
    const result = await f.get(`api?metric=${id}`);
    assert.equal(result.body.data.metrics[0].availability, status);
    assert.ok(!JSON.stringify(result.body).includes("private upstream error"));
  }
});
