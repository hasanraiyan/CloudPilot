import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";

import { loadMonitoringConfig } from "../src/monitoring/config.js";
import { PrometheusClient } from "../src/monitoring/prometheus-client.js";
import type { MonitoringConfig } from "../src/monitoring/config.js";

type Handler = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void;

async function withServer(handler: Handler, run: (port: number) => Promise<void>) {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(address.port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
  }
}

function config(port: number, overrides: Partial<MonitoringConfig> = {}): MonitoringConfig {
  return Object.freeze({
    enabled: true,
    baseUrl: `http://127.0.0.1:${port}`,
    queryTimeoutMs: 1_000,
    maxConcurrentQueries: 4,
    maxRangeSeconds: 604_800,
    minStepSeconds: 15,
    maxPoints: 1_000,
    maxSeries: 100,
    maxResponseBytes: 2_097_152,
    ...overrides,
  });
}

const json = (body: unknown, status = 200) => (_req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

const vector = (value: string) => ({ status: "success", data: { resultType: "vector", result: [{ metric: { job: "prometheus" }, value: [1_700_000_000, value] }] } });
const matrix = () => ({ status: "success", data: { resultType: "matrix", result: [{ metric: { slot: "1" }, values: [[1_700_000_000, "1"], [1_700_000_015, "0"]] }] } });

const instant = (id: string, extra: Record<string, unknown> = {}) => ({ id, timeMs: 1_700_000_000_000, ...extra });
const range = (id: string) => ({ id, startMs: 1_699_999_000_000, endMs: 1_700_000_000_000, stepSeconds: 15 });

test("successful instant query returns typed series", async () => {
  await withServer(json(vector("1")), async (port) => {
    const client = new PrometheusClient(config(port));
    const result = await client.query(instant("platform.targets_up"));
    assert.equal(result.status, "ok");
    assert.equal(result.series[0]?.labels.job, "prometheus");
    assert.equal(result.series[0]?.points[0]?.value, 1);
  });
});

test("successful range query returns matrix points", async () => {
  await withServer(json(matrix()), async (port) => {
    const client = new PrometheusClient(config(port));
    const result = await client.query(range("infra.container_running"));
    assert.equal(result.status, "ok");
    assert.equal(result.series[0]?.points.length, 2);
  });
});

test("empty result is distinguished from zero", async () => {
  await withServer(json({ status: "success", data: { resultType: "vector", result: [] } }), async (port) => {
    const result = await new PrometheusClient(config(port)).query(instant("platform.targets_up"));
    assert.equal(result.status, "empty");
    assert.equal(result.series.length, 0);
  });
});

test("zero value is preserved as zero, not missing", async () => {
  await withServer(json(vector("0")), async (port) => {
    const result = await new PrometheusClient(config(port)).query(instant("platform.targets_up"));
    assert.equal(result.series[0]?.points[0]?.value, 0);
  });
});

test("NaN and Infinity normalize to null", async () => {
  await withServer(json({ status: "success", data: { resultType: "vector", result: [
    { metric: {}, value: [1_700_000_000, "NaN"] },
    { metric: {}, value: [1_700_000_000, "Infinity"] },
  ] } }), async (port) => {
    const result = await new PrometheusClient(config(port)).query(instant("platform.targets_up"));
    assert.equal(result.series[0]?.points[0]?.value, null);
    assert.equal(result.series[1]?.points[0]?.value, null);
  });
});

test("malformed upstream JSON becomes invalid_upstream", async () => {
  await withServer((_req, res) => { res.writeHead(200); res.end("not json"); }, async (port) => {
    const result = await new PrometheusClient(config(port)).query(instant("platform.targets_up"));
    assert.equal(result.status, "invalid_upstream");
  });
});

test("Prometheus HTTP error becomes unavailable", async () => {
  await withServer(json({}, 500), async (port) => {
    const result = await new PrometheusClient(config(port)).query(instant("platform.targets_up"));
    assert.equal(result.status, "unavailable");
  });
});

test("redirect is rejected (redirect: error)", async () => {
  await withServer((_req, res) => { res.writeHead(302, { Location: "http://example.com" }); res.end(); }, async (port) => {
    const result = await new PrometheusClient(config(port)).query(instant("platform.targets_up"));
    assert.equal(result.status, "unavailable");
  });
});

test("unreachable Prometheus becomes unavailable", async () => {
  const result = await new PrometheusClient(config(1)).query(instant("platform.targets_up"));
  assert.equal(result.status, "unavailable");
});

test("request timeout is reported", async () => {
  await withServer(() => {}, async (port) => {
    const result = await new PrometheusClient(config(port, { queryTimeoutMs: 150 })).query(instant("platform.targets_up"));
    assert.equal(result.status, "timeout");
  });
});

test("external cancellation propagates", async () => {
  await withServer(() => {}, async (port) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("cancelled")), 50);
    await assert.rejects(
      new PrometheusClient(config(port, { queryTimeoutMs: 5_000 })).query(instant("platform.targets_up", { signal: controller.signal })),
      /cancelled/,
    );
  });
});

test("disabled monitoring short-circuits", async () => {
  const result = await new PrometheusClient(config(1, { enabled: false })).query(instant("platform.targets_up"));
  assert.equal(result.status, "disabled");
});

test("invalid configuration is rejected at load", () => {
  assert.throws(() => loadMonitoringConfig({ PROMETHEUS_BASE_URL: "ftp://bad" }));
  assert.throws(() => loadMonitoringConfig({ PROMETHEUS_BASE_URL: "http://user:pass@host" }));
  assert.throws(() => loadMonitoringConfig({ PROMETHEUS_QUERY_TIMEOUT_MS: "0" }));
  const ok = loadMonitoringConfig({ MONITORING_API_ENABLED: "false" });
  assert.equal(ok.enabled, false);
  assert.equal(ok.baseUrl, "http://127.0.0.1:9090");
});

test("unsupported query id is rejected", async () => {
  const result = await new PrometheusClient(config(1)).query(instant("does.not.exist"));
  assert.equal(result.status, "invalid_request");
});

test("invalid filters and PromQL injection are rejected", async () => {
  const client = new PrometheusClient(config(1));
  const injection = await client.query(instant("app.request_rate", { filters: { route: 'x") or up(' } }));
  assert.equal(injection.status, "invalid_request");
});

test("excessive range and too many points are rejected", async () => {
  const client = new PrometheusClient(config(1));
  const tooWide = await client.query({ id: "platform.targets_up", startMs: 0, endMs: 1_700_000_000_000, stepSeconds: 15 });
  assert.equal(tooWide.status, "invalid_request");
  const tooMany = await client.query({ id: "platform.targets_up", startMs: 1_699_999_000_000, endMs: 1_700_000_000_000, stepSeconds: 1 });
  assert.equal(tooMany.status, "invalid_request");
});

test("oversized upstream response becomes invalid_upstream", async () => {
  await withServer((_req, res) => { res.writeHead(200); res.end("x".repeat(5_000)); }, async (port) => {
    const result = await new PrometheusClient(config(port, { maxResponseBytes: 200 })).query(instant("platform.targets_up"));
    assert.equal(result.status, "invalid_upstream");
  });
});

test("concurrency limit fails fast with busy", async () => {
  await withServer((_req, res) => { setTimeout(() => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(vector("1"))); }, 300); }, async (port) => {
    const client = new PrometheusClient(config(port, { maxConcurrentQueries: 1 }));
    const first = client.query(instant("platform.targets_up"));
    const second = await client.query(instant("platform.targets_up"));
    assert.equal(second.status, "busy");
    assert.equal((await first).status, "ok");
  });
});

test("ratio unit is preserved (percentage conversion is presentation-only)", async () => {
  await withServer(json(vector("0.5")), async (port) => {
    const result = await new PrometheusClient(config(port)).query(instant("app.error_rate"));
    assert.equal(result.unit, "ratio");
    assert.equal(result.series[0]?.points[0]?.value, 0.5);
  });
});