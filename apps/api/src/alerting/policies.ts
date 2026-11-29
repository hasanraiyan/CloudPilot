/**
 * CloudPilot — Default alert policies (Phase 5.9.7.A)
 *
 * Typed, INACTIVE policy definitions for future activation. These are proposed
 * defaults, not universally safe production thresholds. Every rule is created
 * with `enabled: false` and must be explicitly enabled by an operator after
 * review. Numeric signals use bounded thresholds; state signals omit a numeric
 * threshold and rely on sustained verified observations.
 *
 * Rationale for the sustained windows: at the fixed ~10s collection cadence a
 * `requiredObservations` of 3 means roughly 30s of continuous breach, which
 * filters single-sample spikes while staying responsive. Recovery requires the
 * same count of healthy samples plus hysteresis (recoveryThreshold) so a metric
 * hovering at the threshold does not flap the incident open/closed.
 */

import type { AlertRule } from "./contracts.js";

const WINDOW_MS = 60_000;
const SUSTAINED = 3;
const RECOVERY = 3;

const base = { enabled: false, windowMs: WINDOW_MS, requiredObservations: SUSTAINED, recoveryObservations: RECOVERY } as const;

export const DEFAULT_ALERT_POLICIES: readonly AlertRule[] = Object.freeze([
  // CPU is a percentage of one logical core and may exceed 100%.
  { ...base, id: "policy.cpu.warning", name: "CPU above 80%", category: "CPU_HIGH", severity: "WARNING", scope: "PLATFORM", unit: "percentage", comparison: "GT", threshold: 80, recoveryThreshold: 70 },
  { ...base, id: "policy.cpu.critical", name: "CPU above 95%", category: "CPU_HIGH", severity: "CRITICAL", scope: "PLATFORM", unit: "percentage", comparison: "GT", threshold: 95, recoveryThreshold: 85 },
  // Memory utilization is a ratio; the threshold is expressed as a percentage
  // and normalized to a ratio exactly once by the evaluator.
  { ...base, id: "policy.memory.warning", name: "Memory above 80%", category: "MEMORY_HIGH", severity: "WARNING", scope: "PLATFORM", unit: "ratio", comparison: "GT", threshold: 80, thresholdUnit: "percentage", recoveryThreshold: 70 },
  { ...base, id: "policy.memory.critical", name: "Memory above 95%", category: "MEMORY_HIGH", severity: "CRITICAL", scope: "PLATFORM", unit: "ratio", comparison: "GT", threshold: 95, thresholdUnit: "percentage", recoveryThreshold: 85 },
  // Deployment health is a verified state signal, not a numeric threshold.
  { ...base, id: "policy.deployment.unhealthy", name: "Deployment sustained unhealthy", category: "DEPLOYMENT_UNHEALTHY", severity: "WARNING", scope: "WORKSPACE", unit: "count", requiredObservations: 6, recoveryObservations: 3 },
  { ...base, id: "policy.container.stopped", name: "Container unexpectedly stopped", category: "CONTAINER_STOPPED", severity: "CRITICAL", scope: "WORKSPACE", unit: "count", requiredObservations: 1, recoveryObservations: 1 },
  // Worker/DB/Redis availability distinguish verified failure from failure to observe.
  { ...base, id: "policy.worker.unavailable", name: "Worker sustained unavailable", category: "WORKER_UNAVAILABLE", severity: "WARNING", scope: "PLATFORM", unit: "count", requiredObservations: 3, recoveryObservations: 3 },
  { ...base, id: "policy.postgres.unavailable", name: "PostgreSQL sustained unavailable", category: "POSTGRESQL_UNAVAILABLE", severity: "CRITICAL", scope: "PLATFORM", unit: "count", requiredObservations: 3, recoveryObservations: 2 },
  { ...base, id: "policy.redis.unavailable", name: "Redis sustained unavailable", category: "REDIS_UNAVAILABLE", severity: "CRITICAL", scope: "PLATFORM", unit: "count", requiredObservations: 3, recoveryObservations: 2 },
  { ...base, id: "policy.monitoring.stale", name: "Monitoring data stale", category: "MONITORING_DATA_STALE", severity: "WARNING", scope: "PLATFORM", unit: "seconds", comparison: "GT", threshold: 120, recoveryThreshold: 60, requiredObservations: 3, recoveryObservations: 3 },
  { ...base, id: "policy.recovery.failed", name: "Recovery attempt failed", category: "RECOVERY_FAILED", severity: "CRITICAL", scope: "WORKSPACE", unit: "count", requiredObservations: 1, recoveryObservations: 1 },
]);

/** All default policies are inactive until an operator enables them. */
export function defaultPolicies(): readonly AlertRule[] {
  return DEFAULT_ALERT_POLICIES;
}