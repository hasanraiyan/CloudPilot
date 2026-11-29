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
