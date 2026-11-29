import assert from "node:assert/strict";
import test from "node:test";
import {
  memoryRatioFromObservation, cpuPercentagesFromHistory, MemorySignalCollector,
  CpuHistorySignalCollector, DbRuntimeResolver, createDeploymentRegistryFromDb,
  type ObservationSource, type RuntimeResolver, type TrustedObservation, type TrustedHistoryRow,
} from "../../src/alerting/deployment-signals.ts";
import { resolveCollector } from "../../src/alerting/adapters.ts";

test("memoryRatioFromObservation uses utilization or usage/limit, null when stopped", () => {
  assert.equal(memoryRatioFromObservation({ runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 1, values: { running: 1, utilization: 0.5 } }), 0.5);
  assert.equal(memoryRatioFromObservation({ runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 1, values: { running: 1, usage: 50, limit: 100 } }), 0.5);
  assert.equal(memoryRatioFromObservation({ runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 1, values: { running: 0 } }), null);
  assert.equal(memoryRatioFromObservation({ runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 1, values: { running: 1 } }), null);
});

test("cpuPercentagesFromHistory converts deltas and marks gaps null", () => {
  const out = cpuPercentagesFromHistory([
    { runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 1_000, cpuNs: 0, values: { running: 1 } },
    { runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 2_000, cpuNs: 500_000_000, values: { running: 1 } },
    { runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 3_000, values: { running: 1 } },
  ]);
  assert.equal(out[0]!.value, 50);
  assert.equal(out[1]!.value, null);
});

const scope = { workspaceId: "w", projectId: "p", deploymentId: "d" };
const runtime = { id: "r", attempt: 1, containerId: "c" };
const resolver: RuntimeResolver = { resolveRuntime: async () => runtime };
const obs = (over: Partial<TrustedObservation> = {}): TrustedObservation => ({ runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 1_000, values: { running: 1, utilization: 0.5 }, ...over });
const source = (o: TrustedObservation[], h: TrustedHistoryRow[] = []): ObservationSource => ({ read: async () => o, readHistory: async () => h });

test("MemorySignalCollector returns ratio for a fresh trusted observation", async () => {
  const c = new MemorySignalCollector(source([obs()]), resolver, () => 1_000);
  const out = await c.collect({ runtimeInstanceId: "r", windowMs: 60_000, nowMs: 1_000, scope });
  assert.equal(out.available, true);
  assert.equal(out.identityKey, "r/1/c///");
  assert.equal(out.observations[0]!.value, 0.5);
});

test("MemorySignalCollector fails closed on stale, superseded and missing scope", async () => {
  const stale = new MemorySignalCollector(source([obs({ collectedAtMs: 0 })]), resolver, () => 20_000);
  assert.equal((await stale.collect({ runtimeInstanceId: "r", windowMs: 60_000, nowMs: 1_000, scope })).available, false);
  const superseded = new MemorySignalCollector(source([obs()]), { resolveRuntime: async () => ({ ...runtime, id: "r2" }) });
  assert.equal((await superseded.collect({ runtimeInstanceId: "r", windowMs: 60_000, nowMs: 1_000, scope })).available, false);
  const noScope = new MemorySignalCollector(source([obs()]), resolver);
  assert.equal((await noScope.collect({ runtimeInstanceId: "r", windowMs: 60_000, nowMs: 1_000, scope: null })).available, false);
});

test("CpuHistorySignalCollector converts trusted history to percentages", async () => {
  const rows: TrustedHistoryRow[] = [
    { runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 0, cpuNs: 0, values: { running: 1 } },
    { runtimeInstanceId: "r", attempt: 1, containerId: "c", collectedAtMs: 1_000, cpuNs: 500_000_000, values: { running: 1 } },
  ];
  const c = new CpuHistorySignalCollector(source([], rows), resolver);
  const out = await c.collect({ runtimeInstanceId: "r", windowMs: 60_000, nowMs: 1_000, scope });
  assert.equal(out.available, true);
  assert.equal(out.observations[0]!.value, 50);
});

test("DbRuntimeResolver reads the highest-attempt runtime for the scope", async () => {
  const calls: unknown[][] = [];
  const sql = { query: async (text: string, params: readonly unknown[]) => { calls.push([text, params]); return { rows: [{ id: "r", runtimeAttempt: 3, containerId: "c9" }], rowCount: 1 }; } };
  const r = new DbRuntimeResolver(sql as never);
  const out = await r.resolveRuntime(scope);
  assert.deepEqual(out, { id: "r", attempt: 3, containerId: "c9" });
  assert.deepEqual(calls[0]![1], ["w", "p", "d"]);
});

test("createDeploymentRegistryFromDb is empty without a collector and resolves categories with one", () => {
  assert.equal(resolveCollector(createDeploymentRegistryFromDb(null, {} as never), "CPU_HIGH"), null);
  const reg = createDeploymentRegistryFromDb(source([]), {} as never);
  assert.ok(resolveCollector(reg, "CPU_HIGH"));
  assert.ok(resolveCollector(reg, "MEMORY_HIGH"));
});
