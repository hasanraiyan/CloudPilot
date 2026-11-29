/**
 * CloudPilot — Alert scheduler public surface (Phase 5.9.7.B)
 * Self-contained worker copy; does not import the API source graph.
 */

export * from "./domain/index.js";
export { loadSchedulerConfig, type SchedulerConfig } from "./config.js";
export { computeTargetKey, MAX_TARGET_KEY_LENGTH } from "./target-key.js";
export { type SqlClient, type SqlResult, type SqlRow, type TransactionRunner, withTransaction, errorCode, UNIQUE_VIOLATION } from "./db.js";
export {
  claimLease, renewLease, releaseLease, recordFailure, findDueTargets,
  type ClaimedLease, type DueTarget,
} from "./leases.js";
export {
  persistDecision, StaleLeaseError, RuleChangedError,
  type PersistInput, type PersistResult, type AppliedResult,
} from "./persistence.js";
export {
  CpuSignalCollector, MemorySignalCollector, cpuPercentages, memoryRatio,
  createCollectorRegistry, resolveCollector, unavailableSignal,
  type CollectedSignal, type CollectInput, type SignalCollector, type CollectorRegistry,
  type CpuSample, type CpuHistorySource, type MemorySample, type MemoryCurrentSource,
} from "./adapters.js";
export {
  createAlertMetrics, snapshotMetrics, nullLogger,
  type AlertMetrics, type Counter, type AlertLogger,
} from "./observability.js";
export {
  AlertScheduler,
  type SchedulerDeps, type RuleStore, type IncidentStore, type Clock,
  type TickResult, type TargetOutcome,
} from "./scheduler.js";