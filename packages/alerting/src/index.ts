/**
 * CloudPilot — Shared alerting domain (Phase 5.9.7.B.1)
 * Single pure implementation consumed by the API and the worker scheduler.
 */

export * from "./contracts.js";
export { validateRulePolicy } from "./validate.js";
export { evaluate, freshState, type EvaluationOutcome } from "./evaluate.js";
export { alertFingerprint, isValidFingerprintParts } from "./fingerprint.js";
export {
  canTransition, assertTransition, canAcknowledge, canResolve, eventTypeFor, InvalidAlertTransition,
} from "./lifecycle.js";
export { DEFAULT_ALERT_POLICIES, defaultPolicies } from "./policies.js";