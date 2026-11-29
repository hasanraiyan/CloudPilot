import assert from "node:assert/strict";
import test from "node:test";
import {
  validateRulePolicy, evaluate, alertFingerprint, canTransition, canResolve,
  computeTargetKey, initialEvaluationState,
  type AlertRule, type MetricObservation,
} from "../../src/alerting/index.ts";

const baseRule: AlertRule = {
  id: "11111111-1111-1111-1111-111111111111",
  name: "cpu", category: "CPU_HIGH", severity: "WARNING", scope: "PLATFORM",
  unit: "percentage", comparison: "GT", threshold: 80, recoveryThreshold: 70,
  windowMs: 60_000, requiredObservations: 3, recoveryObservations: 3, enabled: true,
};

const at = (t: number, value: number | null): MetricObservation => ({ timestampMs: t, value });

test("validateRulePolicy accepts a valid rule and rejects bad hysteresis", () => {
  assert.equal(validateRulePolicy(baseRule), null);
  assert.equal(validateRulePolicy({ ...baseRule, recoveryThreshold: 90 }), "invalid recovery hysteresis");
  assert.equal(validateRulePolicy({ ...baseRule, unit: "ratio" }), "category/unit mismatch");
});

test("three breaching samples open; fewer stay insufficient/pending", () => {
  const now = 100_000;
  const obs = [at(now - 30_000, 90), at(now - 20_000, 91), at(now - 10_000, 92)];
  const opened = evaluate({ rule: baseRule, observations: obs, previous: initialEvaluationState(null), nowMs: now, identityKey: null, currentState: null });
  assert.equal(opened.decision.kind, "OPEN");

  const two = evaluate({ rule: baseRule, observations: obs.slice(1), previous: initialEvaluationState(null), nowMs: now, identityKey: null, currentState: null });
  assert.equal(two.decision.kind, "PENDING");
});

test("missing data never resolves an active incident", () => {
  const now = 100_000;
  const r = evaluate({ rule: baseRule, observations: [at(now - 5_000, null)], previous: initialEvaluationState(null), nowMs: now, identityKey: null, currentState: "ACTIVE" });
  assert.equal(r.decision.kind, "INSUFFICIENT_DATA");
});

test("recovery hysteresis resolves only below the recovery threshold", () => {
  const now = 100_000;
  const obs = [at(now - 30_000, 69), at(now - 20_000, 68), at(now - 10_000, 67)];
  const r = evaluate({ rule: baseRule, observations: obs, previous: initialEvaluationState(null), nowMs: now, identityKey: null, currentState: "ACTIVE" });
  assert.equal(r.decision.kind, "RESOLVE");
});

test("conflicting duplicate observations are rejected order-independently", () => {
  const now = 100_000;
  const a = [at(now - 10_000, 90), at(now - 10_000, 50)];
  const b = [at(now - 10_000, 50), at(now - 10_000, 90)];
  const ra = evaluate({ rule: baseRule, observations: a, previous: initialEvaluationState(null), nowMs: now, identityKey: null, currentState: null });
  const rb = evaluate({ rule: baseRule, observations: b, previous: initialEvaluationState(null), nowMs: now, identityKey: null, currentState: null });
  assert.equal(ra.decision.kind, "UNKNOWN");
  assert.equal(rb.decision.kind, "UNKNOWN");
});

test("fingerprint is deterministic and target key is bounded", () => {
  const parts = { ruleId: baseRule.id, scope: "PLATFORM" as const, signal: "cpu" };
  assert.equal(alertFingerprint(parts), alertFingerprint(parts));
  const key = computeTargetKey(parts);
  assert.ok(key && key.length <= 512);
  assert.equal(computeTargetKey({ ...parts, signal: "" }), null);
});

test("lifecycle forbids resolving a resolved alert and ack from resolved", () => {
  assert.equal(canTransition("ACTIVE", "RESOLVED"), true);
  assert.equal(canTransition("RESOLVED", "ACTIVE"), false);
  assert.equal(canResolve("ACKNOWLEDGED"), true);
  assert.equal(canResolve("RESOLVED"), false);
});