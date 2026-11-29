import assert from "node:assert/strict";
import test from "node:test";

import { MonitoringAuthorizationService, type MonitoringAuthDb } from "../src/monitoring/authorization.js";
import { CollectorObservationClient, type DockerObservation } from "../src/monitoring/collector-observations.js";
import type { MonitoringConfig } from "../src/monitoring/config.js";
import { RuntimeMetricIdentityResolver, type RuntimeIdentityDb, type RuntimeRow, type SlotBindingSource } from "../src/monitoring/runtime-identity.js";
import { DeploymentMetricsService } from "../src/monitoring/deployment-metrics.js";
import type { AuthorizedMonitoringScope, RuntimeSlotBinding } from "../src/monitoring/identity-contracts.js";

const WS_A = "11111111-1111-4111-8111-111111111111";
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DEPLOY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RUNTIME = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CONTAINER = "a".repeat(64);

const T0 = 1_700_000_000_000; // ms
const START = T0; // ownership begins
const NOW = T0 + 600_000; // 10 minutes later

const config: MonitoringConfig = Object.freeze({
  enabled: true,
  baseUrl: "http://127.0.0.1:1",
  queryTimeoutMs: 1_000,
  maxConcurrentQueries: 4,
  maxRangeSeconds: 604_800,
  minStepSeconds: 15,
  maxPoints: 1_000,
  maxSeries: 100,
  maxResponseBytes: 2_097_152,
});

function authDb(state: { revoked?: boolean; deleted?: boolean }): MonitoringAuthDb {
  return {
    workspaceMember: { findUnique: async () => state.revoked ? null : { role: "MEMBER" } },
    project: { findFirst: async () => ({ id: PROJECT }) },
    deployment: { findFirst: async () => state.deleted ? null : { id: DEPLOY } },
    deploymentRuntimeInstance: { findFirst: async () => ({ id: RUNTIME, status: "RUNNING" }) },
  } as MonitoringAuthDb;
}

const scopeReq = { workspaceId: WS_A, projectId: PROJECT, deploymentId: DEPLOY };

function runtimeRow(over: Partial<RuntimeRow> = {}): RuntimeRow {
  return {
    id: RUNTIME, workspaceId: WS_A, projectId: PROJECT, deploymentId: DEPLOY,
    runtimeAttempt: 1, status: "RUNNING", containerId: CONTAINER,
    containerName: `/cloudpilot-${PROJECT}-${DEPLOY}-1`,
    startedAt: new Date(START), createdAt: new Date(START), ...over,
  };
}

function runtimeDb(state: { superseded?: boolean }): RuntimeIdentityDb {
  return {
    deploymentRuntimeInstance: {
      findFirst: async (args) => {
        const where = args.where as Record<string, unknown>;
        // Superseded probe (runtimeAttempt gt) must not match.
        if (where.runtimeAttempt && typeof where.runtimeAttempt === "object") return state.superseded ? runtimeRow({ runtimeAttempt: 2 }) : null;
        return runtimeRow();
      },
    },
  };
}

const UUID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TOKEN = "x".repeat(43);

function observation(sequence: number): DockerObservation {
  return {
    slot: 3, containerId: CONTAINER, containerName: runtimeRow().containerName!,
    workspaceId: WS_A, projectId: PROJECT, deploymentId: DEPLOY, runtimeInstanceId: RUNTIME,
    attempt: 1, dockerStartedAt: new Date(START).toISOString(),
    assignmentIncarnation: RUNTIME, collectorIncarnation: UUID, collectedAtMs: NOW - 100 + sequence,
    sequence, success: true, values: { running: 1, usage: 20, limit: 100, utilization: 0.2 },
  };
}

function service(change?: (row: DockerObservation, state: {
  revoked?: boolean; deleted?: boolean; superseded?: boolean;
}) => unknown, enabled = true) {
  const state: { revoked?: boolean; deleted?: boolean; superseded?: boolean } = {};
  const source: SlotBindingSource = { read: async () => [] };
  const resolver = new RuntimeMetricIdentityResolver(runtimeDb(state), source);
  let fetches = 0;
  const client = new CollectorObservationClient(TOKEN, 9470, 1000, async (url, options) => {
    assert.equal(url, "http://127.0.0.1:9470/internal/docker-observations");
    assert.equal(options?.redirect, "error");
    const row = observation(++fetches);
    return Response.json([change ? change(row, state) : row]);
  });
  return {
    metrics: new DeploymentMetricsService(new MonitoringAuthorizationService(authDb(state)), resolver, client, { ...config, enabled }, () => NOW),
    fetchCount: () => fetches,
  };
}

const currentQuery = { id: "infra.container_memory_bytes" };

test("platform and unauthenticated requests are rejected before collector access", async () => {
  const { metrics, fetchCount } = service();
  assert.equal((await metrics.query(USER, scopeReq, { id: "platform.targets_up" })).kind, "restricted");
  assert.equal((await metrics.query(undefined, scopeReq, currentQuery)).kind, "denied");
  assert.equal(fetchCount(), 0);
});

test("historical queries and unverified derived metrics never contact the collector", async () => {
  const { metrics, fetchCount } = service();
  for (const request of [
    { ...currentQuery, timeMs: NOW },
    { ...currentQuery, startMs: START, endMs: NOW, stepSeconds: 15 },
  ]) assert.equal((await metrics.query(USER, scopeReq, request)).kind, "historical");
  for (const id of ["infra.container_cpu_ratio", "infra.container_network_receive_rate"]) {
    assert.equal((await metrics.query(USER, scopeReq, { id })).kind, "identity");
  }
  assert.equal(fetchCount(), 0);
});

test("disabled monitoring never contacts the collector", async () => {
  const { metrics, fetchCount } = service(undefined, false);
  assert.equal((await metrics.query(USER, scopeReq, currentQuery)).kind, "identity");
  assert.equal(fetchCount(), 0);
});

test("returns only the current verified value and collection time, ignoring caller slots", async () => {
  const { metrics } = service();
  for (const [id, value] of [
    ["infra.container_running", 1],
    ["infra.container_memory_bytes", 20],
    ["infra.container_memory_limit_bytes", 100],
    ["infra.container_memory_utilization_ratio", 0.2],
  ] as const) {
    const result = await metrics.query(USER, scopeReq, { id, filters: { slot: 8 } });
    assert.equal(result.kind, "result");
    if (result.kind !== "result") continue;
    assert.deepEqual(result.result.series, [{ labels: {}, points: [{
      timestampMs: NOW - 100 + (["infra.container_running", "infra.container_memory_bytes",
        "infra.container_memory_limit_bytes", "infra.container_memory_utilization_ratio"].indexOf(id) + 1) * 2,
      value,
    }] }]);
  }
});

const alterations: Array<[string, (row: DockerObservation) => unknown]> = [
  ["foreign workspace", (row) => ({ ...row, workspaceId: UUID })],
  ["wrong container", (row) => ({ ...row, containerId: "b".repeat(64) })],
  ["malformed ratio", (row) => ({ ...row, values: { ...row.values, utilization: 0.9 } })],
  ["stale observation", (row) => ({ ...row, collectedAtMs: NOW - 10_001 })],
  ["future observation", (row) => ({ ...row, collectedAtMs: NOW + 1 })],
  ["assignment changed (including ABA)", (row) => row.sequence === 2 ? { ...row, assignmentIncarnation: UUID } : row],
  ["collector restarted", (row) => row.sequence === 2 ? { ...row, collectorIncarnation: RUNTIME } : row],
  ["Docker restarted", (row) => row.sequence === 2 ? { ...row, dockerStartedAt: new Date(START + 1).toISOString() } : row],
  ["out-of-order observation", (row) => ({ ...row, collectedAtMs: NOW - row.sequence })],
  ["replayed observation", () => observation(1)],
];

for (const [description, alter] of alterations) {
  test(`rejects ${description}`, async () => {
    assert.equal((await service(alter).metrics.query(USER, scopeReq, currentQuery)).kind, "identity");
  });
}

for (const key of ["revoked", "deleted", "superseded"] as const) {
  for (const sequence of [1, 2]) {
    test(`rejects ${key} during collector read ${sequence}`, async () => {
      const { metrics } = service((row, state) => {
        if (row.sequence === sequence) state[key] = true;
        return row;
      });
      const result = await metrics.query(USER, { ...scopeReq, runtimeInstanceId: RUNTIME }, currentQuery);
      assert.equal(result.kind, key === "superseded" ? "identity" : "denied");
    });
  }
}

test("collector client rejects oversized bodies, timeouts and concurrent overflow", async () => {
  const oversized = new CollectorObservationClient(TOKEN, 9470, 1000, async () => new Response(" ".repeat(17_000)));
  assert.equal(await oversized.read(), null);
  const keepAlive = setTimeout(() => undefined, 1000);
  try {
    const slow = new CollectorObservationClient(TOKEN, 9470, 25, async (_, options) => {
      await new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(options.signal?.reason)));
      throw new Error("unreachable");
    });
    const first = slow.read();
    const second = slow.read();
    assert.equal(await slow.read(), null);
    assert.deepEqual(await Promise.all([first, second]), [null, null]);
  } finally {
    clearTimeout(keepAlive);
  }
});

const historyQuery = { id: "infra.container_cpu_ratio", startMs: NOW - 100_000, endMs: NOW, stepSeconds: 10 };
function historicalService(rows: unknown, mutate?: (state: { revoked?: boolean; superseded?: boolean }) => void) {
  const state: { revoked?: boolean; superseded?: boolean } = {};
  const client = new CollectorObservationClient(TOKEN, 9470, 100, async (url) => {
    assert.equal(url, `http://127.0.0.1:9470/internal/docker-history/${RUNTIME}/${historyQuery.startMs}/${NOW}`);
    mutate?.(state);
    return Response.json(rows);
  });
  const resolver = new RuntimeMetricIdentityResolver(runtimeDb(state), { read: async () => [] });
  return new DeploymentMetricsService(new MonitoringAuthorizationService(authDb(state)), resolver,
    client, { enabled: true, historicalEnabled: true }, () => NOW);
}

const historicalRow = (sequence: number, cpuNs: number, offset = sequence) => ({
  ...observation(sequence), collectedAtMs: NOW - 90_000 + offset * 10_000, cpuNs,
});

test("CPU uses actual elapsed time and never crosses a gap, reset or incarnation boundary", async () => {
  const rows = [
    historicalRow(1, 0), historicalRow(2, 5_000_000_000),
    historicalRow(3, 1), historicalRow(5, 2),
    { ...historicalRow(6, 10_000_000_000), assignmentIncarnation: UUID },
    { ...historicalRow(7, 30_000_000_000), assignmentIncarnation: UUID, collectedAtMs: NOW - 25_000 + 10_000 },
  ];
  const result = await historicalService(rows).query(USER, scopeReq, historyQuery);
  assert.equal(result.kind, "result");
  if (result.kind !== "result") return;
  assert.equal(result.result.unit, "percentage");
  assert.deepEqual(result.result.series.map((series) => series.points.map((p) => p.value)), [
    [null, 50, null], [null], [null, 20_000_000_000 / 15_000_000_000 * 100],
  ]);
});

test("gauges preserve null values and fragment on missing observations", async () => {
  const row = historicalRow(3, 1);
  const rows = [historicalRow(1, 0), { ...row, values: { running: 1, usage: 20 } }];
  const result = await historicalService(rows).query(USER, scopeReq, {
    ...historyQuery, id: "infra.container_memory_utilization_ratio",
  });
  assert.equal(result.kind, "result");
  if (result.kind !== "result") return;
  assert.deepEqual(result.result.series.map((s) => s.points), [
    [{ timestampMs: rows[0].collectedAtMs, value: 0.2 }],
    [{ timestampMs: row.collectedAtMs, value: null }],
  ]);
});

test("rejects foreign, duplicate, out-of-order and cross-process history", async () => {
  const first = historicalRow(1, 0);
  const second = historicalRow(2, 1);
  for (const rows of [
    [{ ...first, workspaceId: UUID }], [first, first], [second, first],
    [first, { ...second, collectorIncarnation: USER }],
  ]) assert.equal((await historicalService(rows).query(USER, scopeReq, historyQuery)).kind, "identity");
});

test("historical release revalidates membership and runtime", async () => {
  const rows = [historicalRow(1, 0)];
  assert.equal((await historicalService(rows, (state) => { state.revoked = true; })
    .query(USER, scopeReq, historyQuery)).kind, "denied");
  assert.equal((await historicalService(rows, (state) => { state.superseded = true; })
    .query(USER, scopeReq, historyQuery)).kind, "identity");
  assert.equal((await historicalService(rows).query(USER, scopeReq, {
    ...historyQuery, id: "infra.container_network_receive_rate",
  })).kind, "historical");
});

test("historical client enforces its separate response byte and timeout bounds", async () => {
  const big = new CollectorObservationClient(TOKEN, 9470, 100, async () => new Response(" ".repeat(98_305)));
  assert.equal(await big.readHistory(RUNTIME, historyQuery.startMs, NOW), null);
  const timer = setTimeout(() => undefined, 1000);
  try {
    const stalled = new CollectorObservationClient(TOKEN, 9470, 25, async (_, opts) => {
      await new Promise((_, reject) => opts?.signal?.addEventListener("abort", () => reject(opts.signal?.reason)));
      throw new Error("unreachable");
    });
    assert.equal(await stalled.readHistory(RUNTIME, historyQuery.startMs, NOW), null);
  } finally {
    clearTimeout(timer);
  }
});
