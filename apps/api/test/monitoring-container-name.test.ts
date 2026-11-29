import assert from "node:assert/strict";
import test from "node:test";

import { canonicalContainerName, containerNamesEqual } from "../src/monitoring/container-name.js";
import { MonitoringAuthorizationService, type MonitoringAuthDb } from "../src/monitoring/authorization.js";
import { CollectorObservationClient, type DockerObservation } from "../src/monitoring/collector-observations.js";
import type { MonitoringConfig } from "../src/monitoring/config.js";
import { RuntimeMetricIdentityResolver, type RuntimeIdentityDb, type RuntimeRow, type SlotBindingSource } from "../src/monitoring/runtime-identity.js";
import { DeploymentMetricsService } from "../src/monitoring/deployment-metrics.js";

const WS = "11111111-1111-4111-8111-111111111111";
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DEPLOY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RUNTIME = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CONTAINER = "a".repeat(64);
const COLLECTOR = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TOKEN = "x".repeat(43);

const T0 = 1_700_000_000_000;
const NOW = T0 + 600_000;

const config: MonitoringConfig = Object.freeze({
  enabled: true, baseUrl: "http://127.0.0.1:1", queryTimeoutMs: 1_000, maxConcurrentQueries: 4,
  maxRangeSeconds: 604_800, minStepSeconds: 15, maxPoints: 1_000, maxSeries: 100, maxResponseBytes: 2_097_152,
});

const scopeReq = { workspaceId: WS, projectId: PROJECT, deploymentId: DEPLOY };

function authDb(): MonitoringAuthDb {
  return {
    workspaceMember: { findUnique: async () => ({ role: "MEMBER" }) },
    project: { findFirst: async () => ({ id: PROJECT }) },
    deployment: { findFirst: async () => ({ id: DEPLOY }) },
    deploymentRuntimeInstance: { findFirst: async () => ({ id: RUNTIME, status: "RUNNING" }) },
  } as MonitoringAuthDb;
}

// Database stores the name WITHOUT a leading slash (the confirmed production shape).
function runtimeRow(over: Partial<RuntimeRow> = {}): RuntimeRow {
  return {
    id: RUNTIME, workspaceId: WS, projectId: PROJECT, deploymentId: DEPLOY,
    runtimeAttempt: 1, status: "RUNNING", containerId: CONTAINER,
    containerName: `cloudpilot-${PROJECT}-${DEPLOY}-1`,
    startedAt: new Date(T0), createdAt: new Date(T0), ...over,
  };
}

function runtimeDb(): RuntimeIdentityDb {
  return {
    deploymentRuntimeInstance: {
      findFirst: async (args) => {
        const where = args.where as Record<string, unknown>;
        if (where.runtimeAttempt && typeof where.runtimeAttempt === "object") return null;
        return runtimeRow();
      },
    },
  };
}

// Collector reports the name WITH a single leading slash (Docker shape).
function observation(sequence: number, over: Partial<DockerObservation> = {}): DockerObservation {
  return {
    slot: 3, containerId: CONTAINER, containerName: `/cloudpilot-${PROJECT}-${DEPLOY}-1`,
    workspaceId: WS, projectId: PROJECT, deploymentId: DEPLOY, runtimeInstanceId: RUNTIME,
    attempt: 1, dockerStartedAt: new Date(T0).toISOString(),
    assignmentIncarnation: RUNTIME, collectorIncarnation: COLLECTOR, collectedAtMs: NOW - 100 + sequence,
    sequence, success: true, values: { running: 1, usage: 20, limit: 100, utilization: 0.2 }, ...over,
  };
}

function service(rowsFor: (sequence: number) => unknown, opts: { historical?: boolean } = {}) {
  const source: SlotBindingSource = { read: async () => [] };
  const resolver = new RuntimeMetricIdentityResolver(runtimeDb(), source);
  let fetches = 0;
  const client = new CollectorObservationClient(TOKEN, 9470, 1000, async (url) => {
    const sequence = ++fetches;
    if (url.includes("/internal/docker-history/")) return Response.json(rowsFor(sequence));
    return Response.json([rowsFor(sequence)]);
  });
  const metrics = new DeploymentMetricsService(
    new MonitoringAuthorizationService(authDb()), resolver, client,
    { ...config, historicalEnabled: opts.historical ?? true }, () => NOW,
  );
  return { metrics, fetchCount: () => fetches };
}

test("canonicalization permits exactly one optional leading slash", () => {
  assert.equal(canonicalContainerName("/cloudpilot-x"), "cloudpilot-x");
  assert.equal(canonicalContainerName("cloudpilot-x"), "cloudpilot-x");
  assert.equal(containerNamesEqual("/cloudpilot-x", "cloudpilot-x"), true);
  assert.equal(containerNamesEqual("cloudpilot-x", "/cloudpilot-x"), true);
  assert.equal(containerNamesEqual("cloudpilot-x", "cloudpilot-x"), true);
});

test("canonicalization rejects empty, bare slash, multiple slashes and whitespace", () => {
  for (const bad of ["", "/", "//cloudpilot-x", "///x", "   ", "\t"]) {
    assert.equal(canonicalContainerName(bad), null, JSON.stringify(bad));
  }
  assert.equal(canonicalContainerName(null), null);
  assert.equal(canonicalContainerName(undefined), null);
});

test("genuinely different names never compare equal", () => {
  assert.equal(containerNamesEqual("cloudpilot-a", "cloudpilot-b"), false);
  assert.equal(containerNamesEqual("/cloudpilot-a", "cloudpilot-b"), false);
  assert.equal(containerNamesEqual("cloudpilot-a", null), false);
});

test("confirmed mismatch: collector slash vs database name resolves current metrics", async () => {
  const { metrics } = service((sequence) => observation(sequence));
  const result = await metrics.query(USER, scopeReq, { id: "infra.container_memory_bytes" });
  assert.equal(result.kind, "result");
  if (result.kind === "result") {
    assert.equal(result.availability, "available");
    assert.equal(result.result.series[0]?.points[0]?.value, 20);
  }
});

test("valid historical measurements resolve across the name representation difference", async () => {
  const rows = [observation(1, { collectedAtMs: NOW - 20_000 }), observation(2, { collectedAtMs: NOW - 10_000 })];
  const { metrics } = service(() => rows, { historical: true });
  const result = await metrics.query(USER, scopeReq, {
    id: "infra.container_memory_bytes", startMs: NOW - 30_000, endMs: NOW, stepSeconds: 10,
  });
  assert.equal(result.kind, "result");
  if (result.kind === "result") assert.equal(result.availability, "available");
});

test("stopped container still matches identity and reports running=0", async () => {
  const { metrics } = service((sequence) => observation(sequence, { values: { running: 0 } }));
  const result = await metrics.query(USER, scopeReq, { id: "infra.container_running" });
  assert.equal(result.kind, "result");
  if (result.kind === "result") {
    assert.equal(result.result.series[0]?.points[0]?.value, 0);
  }
});

test("unrelated container name is rejected (fail closed, no data)", async () => {
  const foreign = (sequence: number) => observation(sequence, { containerName: `/cloudpilot-${"9".repeat(8)}-other-1` });
  const { metrics } = service(foreign);
  const result = await metrics.query(USER, scopeReq, { id: "infra.container_memory_bytes" });
  assert.equal(result.kind, "identity");
  if (result.kind === "identity") assert.equal(result.result, undefined);
});

test("malformed container names (multiple slashes, empty) are rejected", async () => {
  for (const bad of ["//cloudpilot-x", "", "/"]) {
    const malformed = (sequence: number) => observation(sequence, { containerName: bad });
    const { metrics } = service(malformed);
    const result = await metrics.query(USER, scopeReq, { id: "infra.container_memory_bytes" });
    assert.equal(result.kind, "identity", JSON.stringify(bad));
  }
});

test("different container id is still rejected despite matching name", async () => {
  const other = (sequence: number) => observation(sequence, { containerId: "b".repeat(64) });
  const { metrics } = service(other);
  const result = await metrics.query(USER, scopeReq, { id: "infra.container_memory_bytes" });
  assert.equal(result.kind, "identity");
});