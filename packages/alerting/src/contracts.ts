/**
 * CloudPilot — Alerting domain contracts (shared, Phase 5.9.7.B.1)
 *
 * Pure, typed, side-effect-free types for the alert engine. No database, Docker,
 * network or clock access lives here. Missing, stale, unavailable, unauthorized
 * or invalid data is always represented explicitly (null / INSUFFICIENT_DATA)
 * and is never coerced to zero. This is the single shared implementation used by
 * both the API and the worker scheduler.
 */

export type AlertCategory =
  | "CPU_HIGH"
  | "MEMORY_HIGH"
  | "DEPLOYMENT_UNHEALTHY"
  | "CONTAINER_STOPPED"
  | "WORKER_UNAVAILABLE"
  | "POSTGRESQL_UNAVAILABLE"
  | "REDIS_UNAVAILABLE"
  | "MONITORING_DATA_STALE"
  | "RECOVERY_FAILED";

export type AlertSeverity = "INFO" | "WARNING" | "CRITICAL";

export type AlertState = "ACTIVE" | "ACKNOWLEDGED" | "RESOLVED";

export type AlertScope = "PLATFORM" | "WORKSPACE";

export type AlertComparison = "GT" | "GTE" | "LT" | "LTE";

export type AlertMetricUnit =
  | "ratio"
  | "percentage"
  | "count"
  | "seconds"
  | "milliseconds"
  | "connections"
  | "bytes"
  | "operations_per_second"
  | "requests_per_second";

export type AlertEventType = "OPENED" | "ACKNOWLEDGED" | "RESOLVED" | "UPDATED";

/** A single verified measurement. `null` means unavailable — never zero. */
export type MetricObservation = Readonly<{
  timestampMs: number;
  value: number | null;
}>;

/** A validated alert policy. Thresholds are typed, bounded numbers. */
export type AlertRule = Readonly<{
  id: string;
  name: string;
  description?: string;
  category: AlertCategory;
  severity: AlertSeverity;
  scope: AlertScope;
  projectId?: string;
  unit: AlertMetricUnit;
  comparison?: AlertComparison;
  threshold?: number;
  /** Unit the threshold is expressed in; defaults to `unit` when omitted. */
  thresholdUnit?: AlertMetricUnit;
  recoveryThreshold?: number;
  /** Evaluation window in milliseconds. */
  windowMs: number;
  /** Consecutive breaching observations required to open. */
  requiredObservations: number;
  /** Consecutive recovering observations required to resolve. */
  recoveryObservations: number;
  enabled: boolean;
}>;

/** Previous evaluation state, safe for a distributed scheduler to persist. */
export type EvaluationState = Readonly<{
  breachStreak: number;
  recoveryStreak: number;
  lastObservationMs: number | null;
  lastValue: number | null;
  /** Runtime identity/generation binding; null for platform-scoped signals. */
  identityKey: string | null;
}>;

export const initialEvaluationState = (identityKey: string | null): EvaluationState => ({
  breachStreak: 0,
  recoveryStreak: 0,
  lastObservationMs: null,
  lastValue: null,
  identityKey,
});

export type AlertDecisionKind =
  | "NO_CHANGE"
  | "PENDING"
  | "OPEN"
  | "UPDATE"
  | "RESOLVE"
  | "INSUFFICIENT_DATA"
  | "UNKNOWN";

export type AlertDecision =
  | { readonly kind: "NO_CHANGE" }
  | { readonly kind: "PENDING"; readonly breachStreak: number; readonly required: number }
  | { readonly kind: "OPEN"; readonly value: number }
  | { readonly kind: "UPDATE"; readonly value: number }
  | { readonly kind: "RESOLVE" }
  | { readonly kind: "INSUFFICIENT_DATA" }
  | { readonly kind: "UNKNOWN"; readonly reason: string };

/** Stable identity parts used to derive the deduplication fingerprint. */
export type FingerprintParts = Readonly<{
  ruleId: string;
  scope: AlertScope;
  workspaceId?: string | null;
  projectId?: string | null;
  deploymentId?: string | null;
  runtimeInstanceId?: string | null;
  runtimeGeneration?: number | null;
  signal: string;
}>;

export type EvaluationInput = Readonly<{
  rule: AlertRule;
  observations: readonly MetricObservation[];
  previous: EvaluationState;
  nowMs: number;
  identityKey: string | null;
  /** Current incident state, or null when no unresolved incident exists. */
  currentState: AlertState | null;
}>;