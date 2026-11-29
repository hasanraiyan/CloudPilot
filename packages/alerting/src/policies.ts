/**
 * CloudPilot — Default alert policies (shared, Phase 5.9.7.B.1)
 *
 * Typed, INACTIVE policy definitions. A rule never executes anything; the
 * scheduler and API must explicitly enable a persisted rule.
 */
import type { AlertRule } from "./contracts.js";

const base = { enabled: false, windowMs: 60_000, requiredObservations: 3, recoveryObservations: 3 } as const;

export const DEFAULT_ALERT_POLICIES: readonly AlertRule[] = Object.freeze([
  { ...base, id: "policy.cpu.warning", name: "CPU above 80%", category: "CPU_HIGH", severity: "WARNING", scope: "WORKSPACE", unit: "percentage", comparison: "GT", threshold: 80, recoveryThreshold: 70 },
  { ...base, id: "policy.cpu.critical", name: "CPU above 95%", category: "CPU_HIGH", severity: "CRITICAL", scope: "WORKSPACE", unit: "percentage", comparison: "GT", threshold: 95, recoveryThreshold: 85 },
  { ...base, id: "policy.memory.warning", name: "Memory above 80%", category: "MEMORY_HIGH", severity: "WARNING", scope: "WORKSPACE", unit: "ratio", comparison: "GT", threshold: 80, thresholdUnit: "percentage", recoveryThreshold: 70 },
  { ...base, id: "policy.memory.critical", name: "Memory above 95%", category: "MEMORY_HIGH", severity: "CRITICAL", scope: "WORKSPACE", unit: "ratio", comparison: "GT", threshold: 95, thresholdUnit: "percentage", recoveryThreshold: 85 },
  { ...base, id: "policy.deployment.unhealthy", name: "Deployment sustained unhealthy", category: "DEPLOYMENT_UNHEALTHY", severity: "WARNING", scope: "WORKSPACE", unit: "count", comparison: "GT", threshold: 0.8, recoveryThreshold: 0.2, windowMs: 120_000, requiredObservations: 6, recoveryObservations: 3 },
  { ...base, id: "policy.container.stopped", name: "Container unexpectedly stopped", category: "CONTAINER_STOPPED", severity: "CRITICAL", scope: "WORKSPACE", unit: "count", comparison: "GT", threshold: 0.8, recoveryThreshold: 0.2, requiredObservations: 1, recoveryObservations: 1 },
  { ...base, id: "policy.worker.unavailable", name: "Worker sustained unavailable", category: "WORKER_UNAVAILABLE", severity: "WARNING", scope: "PLATFORM", unit: "count", comparison: "GT", threshold: 0.8, recoveryThreshold: 0.2, requiredObservations: 3, recoveryObservations: 3 },
  { ...base, id: "policy.postgres.unavailable", name: "PostgreSQL sustained unavailable", category: "POSTGRESQL_UNAVAILABLE", severity: "CRITICAL", scope: "PLATFORM", unit: "count", comparison: "GT", threshold: 0.8, recoveryThreshold: 0.2, requiredObservations: 3, recoveryObservations: 2 },
  { ...base, id: "policy.redis.unavailable", name: "Redis sustained unavailable", category: "REDIS_UNAVAILABLE", severity: "CRITICAL", scope: "PLATFORM", unit: "count", comparison: "GT", threshold: 0.8, recoveryThreshold: 0.2, requiredObservations: 3, recoveryObservations: 2 },
  { ...base, id: "policy.monitoring.stale", name: "Monitoring data stale", category: "MONITORING_DATA_STALE", severity: "WARNING", scope: "PLATFORM", unit: "seconds", comparison: "GT", threshold: 120, recoveryThreshold: 60, requiredObservations: 3, recoveryObservations: 3 },
  { ...base, id: "policy.recovery.failed", name: "Recovery attempt failed", category: "RECOVERY_FAILED", severity: "CRITICAL", scope: "WORKSPACE", unit: "count", comparison: "GT", threshold: 0.8, recoveryThreshold: 0.2, requiredObservations: 1, recoveryObservations: 1 },
]);

export function defaultPolicies(): readonly AlertRule[] { return DEFAULT_ALERT_POLICIES; }