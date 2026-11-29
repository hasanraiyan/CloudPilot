/**
 * CloudPilot — Alerting domain contracts (worker compatibility re-export).
 * The single implementation lives in @cloudpilot/alerting (Phase 5.9.7.B.1).
 */
export type {
  AlertCategory, AlertSeverity, AlertState, AlertScope, AlertComparison, AlertMetricUnit,
  AlertEventType, MetricObservation, AlertRule, EvaluationState, AlertDecision, AlertDecisionKind,
  FingerprintParts, EvaluationInput,
} from "@cloudpilot/alerting";
export { initialEvaluationState } from "@cloudpilot/alerting";