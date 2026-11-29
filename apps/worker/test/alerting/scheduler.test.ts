import assert from "node:assert/strict";
import test from "node:test";
import { AlertScheduler, createCollectorRegistry, CpuSignalCollector } from "../../src/alerting/index.ts";
import type { RuleStore, IncidentStore } from "../../src/alerting/scheduler.ts";
import type { SchedulerConfig } from "../../src/alerting/config.ts";
import type { AlertRule } from "../../src/alerting/index.ts";
import { FakeDb, makeEval, makeRule } from "./fake-db.ts";

const RULE = "11111111-1111-1111-1111-111111111111";
const TARGET = "target-1";
const scope = {
  workspaceId: "22222222-2222-4222-8222-222222222222",
  projectId: "44444444-4444-4444-8444-444444444444",
  deploymentId: "55555555-5555-4555-8555-555555555555",
};

const enabledConfig: SchedulerConfig = {
  persistenceEnabled: true, evaluationEnabled: true, apiEnabled: false,
  intervalMs: 15_000, batchSize: 16, concurrency: 2, leaseMs: 60_000, maxAttempts: 5, enabled: true,
};

function toRule(r: { id: string; name: string; scope: "PLATFORM" | "WORKSPACE"; projectId: string | null; category: string; unit: string; severity: string; comparison: string | null; threshold: number | null; thresholdUnit: string | null; recoveryThreshold: number | null; windowSeconds: number; requiredObservations: number; recoveryObservations: number; enabled: boolean }): AlertRule {
  return {
    id: r.id, name: r.name, scope: r.scope, projectId: r.projectId ?? undefined,
    category: r.category as AlertRule["category"], unit: r.unit as AlertRule["unit"],
    severity: r.severity as AlertRule["severity"], comparison: (r.comparison ?? undefined) as AlertRule["comparison"],
    threshold: r.threshold ?? undefined, thresholdUnit: (r.thresholdUnit ?? undefined) as AlertRule["thresholdUnit"],
    recoveryThreshold: r.recoveryThreshold ?? undefined, windowMs: r.windowSeconds * 1_000,
    requiredObservations: r.requiredObservations, recoveryObservations: r.recoveryObservations, enabled: r.enabled,
  };
}

function makeHarness(samples: () => { timestampMs: number; cpuNs: number }[], nowRef: { value: number }) {
  const db = new FakeDb();
  db.addRule(makeRule({ id: RULE, scope: "WORKSPACE", workspaceId: scope.workspaceId, projectId: scope.projectId }));
  const runtimeId = "33333333-3333-3333-3333-333333333333";
  db.addEval(makeEval({ targetKey: TARGET, ruleId: RULE, scope: "WORKSPACE", ...scope, runtimeInstanceId: runtimeId, runtimeGeneration: 0 }));
  db.addDeployment({ id: scope.deploymentId, workspaceId: scope.workspaceId, projectId: scope.projectId });
  db.addRuntime({ id: runtimeId, ...scope, runtimeAttempt: 0 });
  const source = { readHistory: async () => samples() };
  const registry = createCollectorRegistry([new CpuSignalCollector(source)]);
  const rules: RuleStore = { getRule: async (id) => { const r = db.rules.get(id); return r ? toRule(r) : null; } };
  const incidents: IncidentStore = {
    currentState: async (fp) => {
      const inc = db.incidents.find((i) => i.fingerprint === fp && (i.state === "ACTIVE" || i.state === "ACKNOWLEDGED"));
      return inc ? inc.state : null;
    },
  };
  const scheduler = new AlertScheduler({
    config: enabledConfig, sql: db,
    transactions: { run: async (fn) => { await db.query("BEGIN", []); try { const r = await fn(db); await db.query("COMMIT", []); return r; } catch (e) { await db.query("ROLLBACK", []); throw e; } } },
    registry, rules, incidents, ownerId: "owner",
    clock: { now: () => nowRef.value }, backoffBaseMs: 1_000, backoffCapMs: 4_000,
  });
  return { db, scheduler };
}

function due(db: FakeDb): void {
  const row = db.evalRows.get(TARGET)!;
  row.nextEvaluateAt = Date.now() - 1_000;
  row.leaseOwnerId = null; row.leaseToken = null; row.leaseExpiresAt = null;
}

test("disabled scheduler does nothing", async () => {
  const db = new FakeDb();
  db.addRule(makeRule({ id: RULE, scope: "WORKSPACE", workspaceId: scope.workspaceId, projectId: scope.projectId }));
  db.addEval(makeEval({ targetKey: TARGET, ruleId: RULE }));
  const scheduler = new AlertScheduler({
    config: { ...enabledConfig, enabled: false }, sql: db,
    transactions: { run: (fn) => fn(db) },
    registry: createCollectorRegistry([]),
    rules: { getRule: async () => null }, incidents: { currentState: async () => null }, ownerId: "o",
  });
  const r = await scheduler.runOnce();
  assert.equal(r.reason, "disabled");
  assert.equal(r.ran, false);
  assert.equal(db.evalRows.get(TARGET)!.breachStreak, 0);
});

test("open then resolve across ticks", async () => {
  const nowRef = { value: 1_000_000 };
  let phase: "breach" | "recover" = "breach";
  // CPU samples in ns: ~90/91/92% then ~10/11% per 1s step.
  const breach = () => [
    { timestampMs: nowRef.value - 4_000, cpuNs: 0 },
    { timestampMs: nowRef.value - 3_000, cpuNs: 900_000_000 },
    { timestampMs: nowRef.value - 2_000, cpuNs: 1_820_000_000 },
    { timestampMs: nowRef.value - 1_000, cpuNs: 2_740_000_000 },
  ];
  const recover = () => [
    { timestampMs: nowRef.value - 4_000, cpuNs: 0 },
    { timestampMs: nowRef.value - 3_000, cpuNs: 100_000_000 },
    { timestampMs: nowRef.value - 2_000, cpuNs: 210_000_000 },
    { timestampMs: nowRef.value - 1_000, cpuNs: 320_000_000 },
  ];
  const { db, scheduler } = makeHarness(() => (phase === "breach" ? breach() : recover()), nowRef);

  due(db);
  const first = await scheduler.runOnce();
  assert.equal(first.opened, 1);
  assert.equal(db.incidents.length, 1);
  assert.equal(db.events.filter((e) => e.type === "OPENED").length, 1);

  phase = "recover";
  nowRef.value += 4_000;
  due(db);
  const second = await scheduler.runOnce();
  assert.equal(second.resolved, 1);
  assert.equal(db.incidents[0]!.state, "RESOLVED");
  assert.equal(db.events.filter((e) => e.type === "RESOLVED").length, 1);
});

test("collector failure backs off and releases the lease", async () => {
  const nowRef = { value: 1_000_000 };
  const db = new FakeDb();
  db.addRule(makeRule({ id: RULE, scope: "WORKSPACE", workspaceId: scope.workspaceId, projectId: scope.projectId }));
  const runtimeId = "33333333-3333-3333-3333-333333333333";
  db.addEval(makeEval({ targetKey: TARGET, ruleId: RULE, scope: "WORKSPACE", ...scope, runtimeInstanceId: runtimeId, runtimeGeneration: 0 }));
  db.addDeployment({ id: scope.deploymentId, workspaceId: scope.workspaceId, projectId: scope.projectId });
  db.addRuntime({ id: runtimeId, ...scope, runtimeAttempt: 0 });
  const registry = createCollectorRegistry([new CpuSignalCollector({ readHistory: async () => { throw new Error("boom"); } })]);
  const scheduler = new AlertScheduler({
    config: enabledConfig, sql: db,
    transactions: { run: async (fn) => { await db.query("BEGIN", []); try { const r = await fn(db); await db.query("COMMIT", []); return r; } catch (e) { await db.query("ROLLBACK", []); throw e; } } },
    registry,
    rules: { getRule: async (id) => { const r = db.rules.get(id)!; return toRule(r); } },
    incidents: { currentState: async () => null }, ownerId: "owner",
    clock: { now: () => nowRef.value }, backoffBaseMs: 1_000, backoffCapMs: 4_000,
  });
  due(db);
  const r = await scheduler.runOnce();
  assert.equal(r.failures, 1);
  const row = db.evalRows.get(TARGET)!;
  assert.equal(row.leaseOwnerId, null);
  assert.equal(row.failureCount, 1);
  assert.ok(row.nextEvaluateAt > nowRef.value); // backed off into the future
});

test("overlapping runOnce calls do not double-process", async () => {
  const nowRef = { value: 1_000_000 };
  const { db, scheduler } = makeHarness(() => [
    { timestampMs: nowRef.value - 10_000, cpuNs: 0 },
  ], nowRef);
  due(db);
  const p1 = scheduler.runOnce();
  const p2 = scheduler.runOnce();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual([r1.reason, r2.reason].sort(), ["busy", "ok"]);
});