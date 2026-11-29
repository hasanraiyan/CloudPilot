import assert from "node:assert/strict";
import test from "node:test";
import {
  persistDecision, StaleLeaseError, RuleChangedError,
  type PersistInput,
} from "../../src/alerting/persistence.ts";
import { withTransaction } from "../../src/alerting/db.ts";
import { FakeDb, makeEval, makeRule } from "./fake-db.ts";

const RULE = "11111111-1111-1111-1111-111111111111";
const TARGET = "target-1";
const FP = "fingerprint-abc";
const OWNER = "owner-1";
const TOKEN = "token-1";

function seedDb(db: FakeDb): void {
  db.addRule(makeRule({ id: RULE, category: "MONITORING_DATA_STALE", unit: "seconds" }));
  db.addEval(makeEval({ targetKey: TARGET, ruleId: RULE, leaseOwnerId: OWNER, leaseToken: TOKEN, fencingToken: 5n, leaseExpiresAt: Date.now() + 60_000 }));
}

function inputFor(overrides: Partial<PersistInput> = {}): PersistInput {
  const input: PersistInput = {
    targetKey: TARGET, ownerId: OWNER, leaseToken: TOKEN, fencingToken: "5",
    ruleId: RULE, scope: "PLATFORM", workspaceId: null, projectId: null,
    deploymentId: null, runtimeInstanceId: null, runtimeGeneration: null,
    category: "MONITORING_DATA_STALE", unit: "seconds", severity: "WARNING", fingerprint: FP,
    decision: { kind: "OPEN", value: 92 },
    nextState: { breachStreak: 3, recoveryStreak: 0, lastObservationMs: 1_000, lastValue: 92, identityKey: null },
    counted: 3, intervalMs: 15_000, ...overrides,
  };
  return input;
}

function reclaim(db: FakeDb, fencing: bigint): void {
  const row = db.evalRows.get(TARGET)!;
  row.leaseOwnerId = OWNER; row.leaseToken = TOKEN; row.fencingToken = fencing; row.leaseExpiresAt = Date.now() + 60_000;
}

test("OPEN creates an incident and an OPENED event, then releases the lease", async () => {
  const db = new FakeDb();
  seedDb(db);
  const result = await persistDecision(db, inputFor());
  assert.equal(result.status, "applied");
  if (result.status !== "applied") return;
  assert.equal(result.created, true);
  assert.equal(db.incidents.length, 1);
  assert.equal(db.incidents[0]!.state, "ACTIVE");
  assert.equal(db.events.filter((e) => e.type === "OPENED").length, 1);
  const row = db.evalRows.get(TARGET)!;
  assert.equal(row.leaseOwnerId, null);
  assert.equal(row.breachStreak, 3);
});

test("a repeated OPEN increments occurrence without a second OPENED event", async () => {
  const db = new FakeDb();
  seedDb(db);
  await persistDecision(db, inputFor());
  reclaim(db, 6n);
  const second = await persistDecision(db, inputFor({ fencingToken: "6", nextState: { ...inputFor().nextState, lastObservationMs: 2000 } }));
  assert.equal(second.status, "applied");
  if (second.status !== "applied") return;
  assert.equal(second.created, false);
  assert.equal(db.incidents[0]!.occurrenceCount, 2);
  assert.equal(db.events.filter((e) => e.type === "OPENED").length, 1);
});

test("RESOLVE transitions the incident and appends a RESOLVED event", async () => {
  const db = new FakeDb();
  seedDb(db);
  await persistDecision(db, inputFor());
  reclaim(db, 7n);
  const r = await persistDecision(db, inputFor({ fencingToken: "7", decision: { kind: "RESOLVE" }, nextState: { ...inputFor().nextState, lastObservationMs: 2000 } }));
  assert.equal(r.status, "applied");
  if (r.status !== "applied") return;
  assert.equal(r.resolved, true);
  assert.equal(db.incidents[0]!.state, "RESOLVED");
  assert.equal(db.events.filter((e) => e.type === "RESOLVED").length, 1);
});

test("a stale lease rolls back and creates no incident", async () => {
  const db = new FakeDb();
  seedDb(db);
  await assert.rejects(() => withTransaction(db, (tx) => persistDecision(tx, inputFor({ ownerId: "someone-else" }))), StaleLeaseError);
  assert.equal(db.incidents.length, 0);
  assert.equal(db.events.length, 0);
});

test("a rule identity change rolls back with RuleChangedError", async () => {
  const db = new FakeDb();
  seedDb(db);
  const input = inputFor({ scope: "WORKSPACE", workspaceId: "22222222-2222-2222-2222-222222222222" });
  await assert.rejects(() => withTransaction(db, (tx) => persistDecision(tx, input)), RuleChangedError);
  assert.equal(db.incidents.length, 0);
});

test("a disabled rule is a no-op", async () => {
  const db = new FakeDb();
  seedDb(db);
  db.rules.get(RULE)!.enabled = false;
  const r = await persistDecision(db, inputFor());
  assert.equal(r.status, "noop");
  assert.equal(db.incidents.length, 0);
});

test("duplicate observation does not inflate occurrenceCount", async () => {
  const db = new FakeDb();
  seedDb(db);
  const open = inputFor({ nextState: { breachStreak: 3, recoveryStreak: 0, lastObservationMs: 1_000, lastValue: 92, identityKey: null } });
  await persistDecision(db, open);
  reclaim(db, 6n);
  const dup = inputFor({ fencingToken: "6", decision: { kind: "UPDATE", value: 92 }, nextState: { breachStreak: 3, recoveryStreak: 0, lastObservationMs: 1_000, lastValue: 92, identityKey: null } });
  await persistDecision(db, dup);
  assert.equal(db.incidents[0]!.occurrenceCount, 1); // same observation key
  reclaim(db, 7n);
  const changed = inputFor({ fencingToken: "7", decision: { kind: "UPDATE", value: 93 }, nextState: { breachStreak: 3, recoveryStreak: 0, lastObservationMs: 2_000, lastValue: 93, identityKey: null } });
  await persistDecision(db, changed);
  assert.equal(db.incidents[0]!.occurrenceCount, 2); // new observation key
});

test("runtime supersession rolls back with RuleChangedError", async () => {
  const db = new FakeDb();
  seedDb(db);
  const runtimeId = "33333333-3333-3333-3333-333333333333";
  const workspaceId = "22222222-2222-4222-8222-222222222222";
  const projectId = "44444444-4444-4444-8444-444444444444";
  const deploymentId = "55555555-5555-4555-8555-555555555555";
  Object.assign(db.rules.get(RULE)!, { scope: "WORKSPACE", workspaceId, projectId, category: "CPU_HIGH", unit: "percentage" });
  const scope = { workspaceId, projectId, deploymentId };
  db.addDeployment({ id: deploymentId, workspaceId, projectId });
  db.addRuntime({ id: runtimeId, ...scope, runtimeAttempt: 3 });
  db.addRuntime({ id: "66666666-6666-4666-8666-666666666666", ...scope, runtimeAttempt: 5 });
  const input = inputFor({ scope: "WORKSPACE", ...scope, category: "CPU_HIGH", unit: "percentage", runtimeInstanceId: runtimeId, runtimeGeneration: 3 });
  await assert.rejects(() => withTransaction(db, (tx) => persistDecision(tx, input)), RuleChangedError);
  assert.equal(db.incidents.length, 0);
});

test("an expired lease cannot commit", async () => {
  const db = new FakeDb();
  seedDb(db);
  const row = db.evalRows.get(TARGET)!;
  row.leaseExpiresAt = Date.now() - 1_000; // already expired
  await assert.rejects(() => withTransaction(db, (tx) => persistDecision(tx, inputFor())), StaleLeaseError);
  assert.equal(db.incidents.length, 0);
});