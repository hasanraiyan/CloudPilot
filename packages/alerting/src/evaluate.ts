/**
 * CloudPilot — Pure alert evaluation (shared, Phase 5.9.7.B.1)
 *
 * Deterministic, side-effect-free state machine. It never queries Prometheus,
 * performs Docker operations, or triggers recovery. Missing/stale/unavailable/
 * invalid data is never treated as zero and never resolves an incident.
 *
 * Counting is always recomputed from the observations supplied for the current
 * evaluation window; previous streaks are NOT carried forward. This makes the
 * result idempotent across overlapping or repeated calls while `previous` still
 * informs continuity only through the persisted identity binding.
 */

import {
  type AlertComparison,
  type AlertDecision,
  type AlertRule,
  type EvaluationInput,
  type EvaluationState,
  type MetricObservation,
  initialEvaluationState,
} from "./contracts.js";
import { validateRulePolicy } from "./validate.js";

const INVERSE: Readonly<Record<AlertComparison, AlertComparison>> = {
  GT: "LTE",
  GTE: "LT",
  LT: "GTE",
  LTE: "GT",
};

function compare(value: number, threshold: number, comparison: AlertComparison): boolean {
  switch (comparison) {
    case "GT": return value > threshold;
    case "GTE": return value >= threshold;
    case "LT": return value < threshold;
    case "LTE": return value <= threshold;
  }
}

/** Normalize a threshold into the metric unit exactly once. */
function normalizeThreshold(rule: AlertRule): number | null {
  if (rule.threshold === undefined) return null;
  if (!rule.thresholdUnit || rule.thresholdUnit === rule.unit) return rule.threshold;
  if (rule.unit === "ratio" && rule.thresholdUnit === "percentage") return rule.threshold / 100;
  return null; // unsupported conversion
}

/**
 * Keep only finite, in-window, non-future observations; reject NaN/Infinity and
 * non-finite timestamps as UNKNOWN; deduplicate by timestamp and sort ascending
 * so the same observation is never counted twice. Conflicting duplicates (same
 * timestamp, different values) are order-independent: rejected as UNKNOWN.
 */
function prepare(observations: readonly MetricObservation[], windowMs: number, nowMs: number):
  | { ok: true; rows: MetricObservation[] }
  | { ok: false; reason: string } {
  const cutoff = nowMs - windowMs;
  const byTime = new Map<number, number | null>();
  for (const observation of observations) {
    if (!Number.isFinite(observation.timestampMs)) return { ok: false, reason: "non-finite timestamp" };
    if (observation.value !== null && !Number.isFinite(observation.value)) return { ok: false, reason: "non-finite value" };
    if (observation.timestampMs > nowMs || observation.timestampMs <= cutoff) continue; // future or out-of-window
    const existing = byTime.get(observation.timestampMs);
    if (byTime.has(observation.timestampMs) && existing !== observation.value) {
      return { ok: false, reason: "conflicting duplicate observation" };
    }
    byTime.set(observation.timestampMs, observation.value); // identical duplicate is idempotent
  }
  const rows = [...byTime.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([timestampMs, value]) => ({ timestampMs, value }));
  return { ok: true, rows };
}

function isRecovery(value: number, rule: AlertRule, comparison: AlertComparison, threshold: number): boolean {
  if (rule.recoveryThreshold !== undefined) {
    const recovery = rule.unit === "ratio" && rule.thresholdUnit === "percentage"
      ? rule.recoveryThreshold / 100 : rule.recoveryThreshold;
    return compare(value, recovery, INVERSE[comparison]);
  }
  return !compare(value, threshold, comparison);
}

/** A gap larger than this between consecutive samples breaks continuity. */
function maxGapMs(rule: AlertRule): number {
  return Math.max(1, Math.floor(rule.windowMs / rule.requiredObservations));
}

export type EvaluationOutcome = Readonly<{
  decision: AlertDecision;
  state: EvaluationState;
}>;

export function evaluate(input: EvaluationInput): EvaluationOutcome {
  const { rule, nowMs, identityKey, currentState } = input;
  const identity = identityKey ?? null;

  const invalid = validateRulePolicy(rule);
  if (invalid) {
    return { decision: { kind: "UNKNOWN", reason: invalid }, state: input.previous };
  }
  if (!rule.enabled) {
    return { decision: { kind: "NO_CHANGE" }, state: input.previous };
  }

  const prepared = prepare(input.observations, rule.windowMs, nowMs);
  if (!prepared.ok) {
    return { decision: { kind: "UNKNOWN", reason: prepared.reason }, state: input.previous };
  }

  const threshold = normalizeThreshold(rule);
  const comparison = rule.comparison;
  const gap = maxGapMs(rule);
  let breachStreak = 0;
  let recoveryStreak = 0;
  let lastObservationMs: number | null = null;
  let lastValue: number | null = null;
  let previousCountedMs: number | null = null;
  let counted = 0;

  if (comparison && threshold !== null) {
    for (const row of prepared.rows) {
      if (row.value === null) continue; // missing data never advances a streak
      // Break continuity across an unverifiable gap between samples.
      if (previousCountedMs !== null && row.timestampMs - previousCountedMs > gap) {
        breachStreak = 0;
        recoveryStreak = 0;
      }
      counted += 1;
      previousCountedMs = row.timestampMs;
      lastObservationMs = row.timestampMs;
      lastValue = row.value;
      if (compare(row.value, threshold, comparison)) {
        breachStreak += 1;
        recoveryStreak = 0;
      } else {
        recoveryStreak = isRecovery(row.value, rule, comparison, threshold) ? recoveryStreak + 1 : 0;
        breachStreak = 0;
      }
    }
  }

  const nextState: EvaluationState = {
    breachStreak,
    recoveryStreak,
    lastObservationMs,
    lastValue,
    identityKey: identity,
  };

  const decision = decide(rule, currentState, counted, breachStreak, recoveryStreak, lastValue, comparison, threshold);
  return { decision, state: nextState };
}

function decide(
  rule: AlertRule,
  currentState: EvaluationInput["currentState"],
  counted: number,
  breachStreak: number,
  recoveryStreak: number,
  lastValue: number | null,
  comparison: AlertComparison | undefined,
  threshold: number | null,
): AlertDecision {
  if (currentState === null) {
    if (counted === 0) return { kind: "INSUFFICIENT_DATA" };
    if (breachStreak >= rule.requiredObservations && lastValue !== null) return { kind: "OPEN", value: lastValue };
    if (breachStreak > 0) return { kind: "PENDING", breachStreak, required: rule.requiredObservations };
    return counted < rule.requiredObservations ? { kind: "INSUFFICIENT_DATA" } : { kind: "NO_CHANGE" };
  }

  // An unresolved incident exists: never resolve without fresh data.
  if (counted === 0 || lastValue === null) return { kind: "INSUFFICIENT_DATA" };

  if (comparison && threshold !== null &&
      recoveryStreak >= rule.recoveryObservations &&
      isRecovery(lastValue, rule, comparison, threshold)) {
    return { kind: "RESOLVE" };
  }
  if (breachStreak > 0) return { kind: "UPDATE", value: lastValue };
  return { kind: "NO_CHANGE" };
}

/** Convenience for callers that only need the initial state. */
export function freshState(identityKey: string | null): EvaluationState {
  return initialEvaluationState(identityKey);
}
