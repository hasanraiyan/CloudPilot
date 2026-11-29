/**
 * CloudPilot — Alert rule policy validation (shared, Phase 5.9.7.B.1)
 *
 * Pure, bounded validation shared by the evaluator and the rule API so
 * application rules and database CHECK constraints stay consistent. Returns a
 * human-readable reason on the first violation, or null when the rule is valid.
 */

import type { AlertCategory, AlertMetricUnit, AlertRule } from "./contracts.js";

const MAX_WINDOW_MS = 604_800_000;
const MAX_OBSERVATIONS = 10_000;
const MAX_NAME = 200;
const MAX_DESCRIPTION = 1_000;
const MAX_MAGNITUDE = 1_000_000_000;

/** The only unit each category is defined in terms of. */
const CATEGORY_UNIT: Readonly<Record<AlertCategory, AlertMetricUnit>> = Object.freeze({
  CPU_HIGH: "percentage",
  MEMORY_HIGH: "ratio",
  MONITORING_DATA_STALE: "seconds",
  DEPLOYMENT_UNHEALTHY: "count",
  CONTAINER_STOPPED: "count",
  WORKER_UNAVAILABLE: "count",
  POSTGRESQL_UNAVAILABLE: "count",
  REDIS_UNAVAILABLE: "count",
  RECOVERY_FAILED: "count",
});

function normalizeThreshold(rule: AlertRule): number | null {
  if (rule.threshold === undefined) return null;
  if (!rule.thresholdUnit || rule.thresholdUnit === rule.unit) return rule.threshold;
  if (rule.unit === "ratio" && rule.thresholdUnit === "percentage") return rule.threshold / 100;
  return null; // unsupported conversion
}

export function validateRulePolicy(rule: AlertRule): string | null {
  if (typeof rule.name !== "string" || rule.name.length === 0 || rule.name.length > MAX_NAME) return "invalid name";
  if (rule.description !== undefined && (typeof rule.description !== "string" || rule.description.length > MAX_DESCRIPTION)) return "invalid description";
  if (!Number.isFinite(rule.windowMs) || rule.windowMs <= 0 || rule.windowMs > MAX_WINDOW_MS) return "invalid window";
  if (!Number.isSafeInteger(rule.requiredObservations) || rule.requiredObservations < 1 || rule.requiredObservations > MAX_OBSERVATIONS) return "invalid required observations";
  if (!Number.isSafeInteger(rule.recoveryObservations) || rule.recoveryObservations < 1 || rule.recoveryObservations > MAX_OBSERVATIONS) return "invalid recovery observations";
  if (CATEGORY_UNIT[rule.category] !== rule.unit) return "category/unit mismatch";

  const hasThreshold = rule.comparison !== undefined || rule.threshold !== undefined;
  if (hasThreshold) {
    if (rule.comparison === undefined || rule.threshold === undefined || !Number.isFinite(rule.threshold)) return "invalid threshold";
    if (Math.abs(rule.threshold) > MAX_MAGNITUDE) return "threshold out of range";
    const normalized = normalizeThreshold(rule);
    if (normalized === null) return "unsupported threshold unit";
    if (rule.thresholdUnit !== undefined && rule.thresholdUnit !== rule.unit &&
        !(rule.unit === "ratio" && rule.thresholdUnit === "percentage")) return "incompatible threshold unit";
    if (rule.recoveryThreshold !== undefined) {
      if (!Number.isFinite(rule.recoveryThreshold) || Math.abs(rule.recoveryThreshold) > MAX_MAGNITUDE) return "invalid recovery threshold";
      // Hysteresis must move in the recovering direction, strictly inside the breach threshold.
      if (rule.comparison === "GT" || rule.comparison === "GTE") {
        if (!(rule.recoveryThreshold < rule.threshold)) return "invalid recovery hysteresis";
      } else if (!(rule.recoveryThreshold > rule.threshold)) return "invalid recovery hysteresis";
    }
  } else if (rule.recoveryThreshold !== undefined) {
    return "recovery threshold without comparison";
  }
  return null;
}