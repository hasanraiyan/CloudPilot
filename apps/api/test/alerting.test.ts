import assert from "node:assert/strict";
import test from "node:test";

import {
  alertFingerprint, assertTransition, canAcknowledge, canResolve, canTransition,
  evaluate, freshState, InvalidAlertTransition, loadAlertConfig, DEFAULT_ALERT_POLICIES,
  type AlertRule, type EvaluationState, type MetricObservation,
} from "../src/alerting/index.js";

const NOW = 1_700_000_000_000;
const UUID = "11111111-1111-4111-8111-111111111111";

function rule(over: Partial<AlertRule> = {}): AlertRule {
  return {
    id: UUID, name: "r", category: "CPU_HIGH", severity: "WARNING", scope: "PLATFORM",
    unit: "percentage", comparison: "GT", threshold: 80, recoveryThreshold: 70,
    windowMs: 60_000, requiredObservations: 3, recoveryObservations: 3, enabled: true, ...over,
  };
}

const at = (secondsAgo: number, value: number | null): MetricObservation => ({ timestampMs: NOW - secondsAgo * 1000, value });
const state = (over: Partial<EvaluationState> = {}): EvaluationState => ({ ...freshState(null), ...over });

test("invalid rules are rejected as UNKNOWN", () => {
  for (const bad of [
    rule({ windowMs: 0 }),
    rule({ requiredObservations: 0 }),
    rule({ recoveryObservations: 0 }),
    rule({ threshold: Number.NaN }),
    rule({ comparison: "GT", threshold: undefined }),
    rule({ unit: "ratio", thresholdUnit: "seconds", threshold: 80 }),
    rule({ recoveryThreshold: Number.POSITIVE_INFINITY }),
  ]) {
    const outcome = evaluate({ rule: bad, observations: [at(1, 90)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
    assert.equal(outcome.decision.kind, "UNKNOWN", JSON.stringify(bad));
  }
});

test("disabled rule is a no-op", () => {
  const outcome = evaluate({ rule: rule({ enabled: false }), observations: [at(1, 90)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(outcome.decision.kind, "NO_CHANGE");
});

test("threshold boundary respects the comparison operator", () => {
  const obs = [at(20, 80), at(10, 80), at(1, 80)];
  const gt = evaluate({ rule: rule({ comparison: "GT", threshold: 80 }), observations: obs, previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal((gt.decision as { kind: string }).kind, "NO_CHANGE");
  const gte = evaluate({ rule: rule({ comparison: "GTE", threshold: 80 }), observations: obs, previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal((gte.decision as { kind: string }).kind, "OPEN");
});

test("sustained breach opens only after the required observations", () => {
  const two = evaluate({ rule: rule(), observations: [at(20, 90), at(10, 90)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(two.decision.kind, "PENDING");
  const three = evaluate({ rule: rule(), observations: [at(20, 90), at(10, 90), at(1, 90)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(three.decision.kind, "OPEN");
  if (three.decision.kind === "OPEN") assert.equal(three.decision.value, 90);
});

test("recovery hysteresis holds in the band and resolves below recovery threshold", () => {
  const open = { ...state(), identityKey: null };
  const inBand = evaluate({ rule: rule(), observations: [at(20, 75), at(10, 75), at(1, 75)], previous: open, nowMs: NOW, identityKey: null, currentState: "ACTIVE" });
  assert.equal(inBand.decision.kind, "NO_CHANGE");
  const recovered = evaluate({ rule: rule(), observations: [at(20, 70), at(10, 70), at(1, 70)], previous: open, nowMs: NOW, identityKey: null, currentState: "ACKNOWLEDGED" });
  assert.equal(recovered.decision.kind, "RESOLVE");
});

test("missing and stale data never resolve or fabricate zero", () => {
  const open = { ...state(), identityKey: null };
  const missing = evaluate({ rule: rule(), observations: [at(5, null), at(1, null)], previous: open, nowMs: NOW, identityKey: null, currentState: "ACTIVE" });
  assert.equal(missing.decision.kind, "INSUFFICIENT_DATA");
  const stale = evaluate({ rule: rule(), observations: [at(120, 90), at(90, 90)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(stale.decision.kind, "INSUFFICIENT_DATA");
});

test("non-finite values and timestamps are rejected as UNKNOWN", () => {
  const nan = evaluate({ rule: rule(), observations: [at(1, Number.NaN)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(nan.decision.kind, "UNKNOWN");
  const badTs = evaluate({ rule: rule(), observations: [{ timestampMs: Number.POSITIVE_INFINITY, value: 90 }], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(badTs.decision.kind, "UNKNOWN");
});

test("duplicate and out-of-order observations are counted once", () => {
  const outcome = evaluate({ rule: rule(), observations: [at(10, 90), at(20, 90), at(20, 90), at(1, 90)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(outcome.decision.kind, "OPEN");
  assert.equal(outcome.state.breachStreak, 3);
});

test("runtime identity change breaks evaluation continuity", () => {
  const outcome = evaluate({ rule: rule(), observations: [at(1, 90)], previous: state({ identityKey: "runtime-A", breachStreak: 2 }), nowMs: NOW, identityKey: "runtime-B", currentState: null });
  assert.equal(outcome.decision.kind, "PENDING");
  assert.equal(outcome.state.breachStreak, 1);
});

test("CPU may exceed 100% and is compared directly", () => {
  const outcome = evaluate({ rule: rule({ threshold: 95, recoveryThreshold: 85 }), observations: [at(20, 150), at(10, 150), at(1, 150)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(outcome.decision.kind, "OPEN");
  if (outcome.decision.kind === "OPEN") assert.equal(outcome.decision.value, 150);
});

test("memory ratio threshold is normalized from percentage exactly once", () => {
  const r = rule({ category: "MEMORY_HIGH", unit: "ratio", threshold: 80, thresholdUnit: "percentage", recoveryThreshold: 70 });
  const above = evaluate({ rule: r, observations: [at(20, 0.85), at(10, 0.85), at(1, 0.85)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(above.decision.kind, "OPEN");
  const below = evaluate({ rule: r, observations: [at(20, 0.79), at(10, 0.79), at(1, 0.79)], previous: state(), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal((below.decision as { kind: string }).kind, "NO_CHANGE");
});

test("fingerprint is deterministic and identity-sensitive", () => {
  const parts = { ruleId: UUID, scope: "WORKSPACE" as const, workspaceId: UUID, projectId: UUID, deploymentId: UUID, runtimeInstanceId: UUID, runtimeGeneration: 1, signal: "cpu" };
  const a = alertFingerprint(parts);
  const b = alertFingerprint(parts);
  assert.ok(a && a === b && a.length === 64);
  assert.notEqual(alertFingerprint({ ...parts, runtimeGeneration: 2 }), a);
  assert.notEqual(alertFingerprint({ ...parts, signal: "memory" }), a);
  assert.equal(alertFingerprint({ ...parts, scope: "PLATFORM" }), null);
  assert.equal(alertFingerprint({ ...parts, ruleId: "nope" }), null);
});

test("lifecycle transitions are explicit and acknowledgement is not resolution", () => {
  assert.equal(canTransition("ACTIVE", "ACKNOWLEDGED"), true);
  assert.equal(canTransition("ACTIVE", "RESOLVED"), true);
  assert.equal(canTransition("ACKNOWLEDGED", "RESOLVED"), true);
  assert.equal(canTransition("RESOLVED", "ACTIVE"), false);
  assert.equal(canTransition("ACKNOWLEDGED", "ACTIVE"), false);
  assert.equal(canAcknowledge("ACTIVE"), true);
  assert.equal(canAcknowledge("ACKNOWLEDGED"), false);
  assert.equal(canResolve("ACKNOWLEDGED"), true);
  assert.equal(canResolve("RESOLVED"), false);
  assert.equal(canTransition("RESOLVED", "RESOLVED"), false);
  assert.throws(() => assertTransition("RESOLVED", "ACTIVE"), InvalidAlertTransition);
});

test("alerting feature flags default to disabled and parse strictly", () => {
  const off = loadAlertConfig({});
  assert.deepEqual(off, { persistenceEnabled: false, evaluationEnabled: false, apiEnabled: false });
  assert.equal(loadAlertConfig({ ALERT_API_ENABLED: "true" }).apiEnabled, true);
  assert.equal(loadAlertConfig({ ALERT_PERSISTENCE_ENABLED: "1" }).persistenceEnabled, true);
  assert.equal(loadAlertConfig({ ALERT_EVALUATION_ENABLED: "0" }).evaluationEnabled, false);
  assert.throws(() => loadAlertConfig({ ALERT_API_ENABLED: "yes" }));
});

test("all default policies are inactive", () => {
  assert.ok(DEFAULT_ALERT_POLICIES.length > 0);
  assert.ok(DEFAULT_ALERT_POLICIES.every((policy) => policy.enabled === false));
});

test("repeated evaluation of the same window is idempotent (no cross-call double counting)", () => {
  const observations = [at(20, 90), at(10, 90), at(1, 90)];
  const first = evaluate({ rule: rule(), observations, previous: freshState(null), nowMs: NOW, identityKey: null, currentState: null });
  const second = evaluate({ rule: rule(), observations, previous: first.state, nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(first.decision.kind, "OPEN");
  assert.equal(second.decision.kind, "OPEN");
  assert.equal(second.state.breachStreak, 3);
});

test("conflicting duplicate samples are rejected order-independently", () => {
  const a = [at(30, 90), at(20, 90), at(20, 50), at(10, 90)];
  const b = [at(10, 90), at(20, 50), at(20, 90), at(30, 90)];
  const ra = evaluate({ rule: rule(), observations: a, previous: freshState(null), nowMs: NOW, identityKey: null, currentState: null });
  const rb = evaluate({ rule: rule(), observations: b, previous: freshState(null), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(ra.decision.kind, "UNKNOWN");
  assert.equal(rb.decision.kind, "UNKNOWN");
});

test("identical duplicate samples are deduplicated idempotently", () => {
  const outcome = evaluate({ rule: rule(), observations: [at(20, 90), at(20, 90), at(10, 90), at(1, 90)], previous: freshState(null), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(outcome.decision.kind, "OPEN");
  assert.equal(outcome.state.breachStreak, 3);
});

test("excessive observation gaps break breach continuity", () => {
  // Gaps of 20s and 25s with a 60s window / 3 required (max gap 20s): the 25s gap resets.
  const observations = [at(50, 90), at(30, 90), at(5, 90)];
  const outcome = evaluate({ rule: rule(), observations, previous: freshState(null), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(outcome.decision.kind, "PENDING");
  assert.equal(outcome.state.breachStreak, 1);
});

test("invalid recovery hysteresis direction is rejected", () => {
  const bad = rule({ comparison: "GT", threshold: 80, recoveryThreshold: 85 });
  const outcome = evaluate({ rule: bad, observations: [at(1, 90)], previous: freshState(null), nowMs: NOW, identityKey: null, currentState: null });
  assert.equal(outcome.decision.kind, "UNKNOWN");
});

test("category/unit mismatch and empty name are rejected", () => {
  const mismatch = rule({ category: "CPU_HIGH", unit: "ratio", threshold: 80 });
  assert.equal(evaluate({ rule: mismatch, observations: [at(1, 90)], previous: freshState(null), nowMs: NOW, identityKey: null, currentState: null }).decision.kind, "UNKNOWN");
  const unnamed = rule({ name: "" });
  assert.equal(evaluate({ rule: unnamed, observations: [at(1, 90)], previous: freshState(null), nowMs: NOW, identityKey: null, currentState: null }).decision.kind, "UNKNOWN");
});