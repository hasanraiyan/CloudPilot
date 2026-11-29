/**
 * CloudPilot — Alert lifecycle transitions (worker compatibility re-export).
 * The single implementation lives in @cloudpilot/alerting (Phase 5.9.7.B.1).
 */
export {
  canTransition, assertTransition, canAcknowledge, canResolve, eventTypeFor, InvalidAlertTransition,
} from "@cloudpilot/alerting";