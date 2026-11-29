/**
 * CloudPilot — Alert lifecycle transitions (shared, Phase 5.9.7.B.1)
 *
 * Pure, explicit lifecycle rules. Acknowledging an alert records that an actor
 * has seen it; it never implies the underlying incident recovered. Resolution is
 * a separate transition driven by the evaluator, not by acknowledgement.
 */

import type { AlertEventType, AlertState } from "./contracts.js";

const ALLOWED: Readonly<Record<AlertState, readonly AlertState[]>> = Object.freeze({
  ACTIVE: ["ACKNOWLEDGED", "RESOLVED"],
  ACKNOWLEDGED: ["RESOLVED"],
  RESOLVED: [],
});

export function canTransition(from: AlertState, to: AlertState): boolean {
  return ALLOWED[from].includes(to);
}

export class InvalidAlertTransition extends Error {
  constructor(public readonly from: AlertState, public readonly to: AlertState) {
    super(`Invalid alert transition ${from} -> ${to}`);
    this.name = "InvalidAlertTransition";
  }
}

export function assertTransition(from: AlertState, to: AlertState): void {
  if (!canTransition(from, to)) throw new InvalidAlertTransition(from, to);
}

/** The event type recorded for a successful transition. */
export function eventTypeFor(to: AlertState): AlertEventType {
  switch (to) {
    case "ACKNOWLEDGED":
      return "ACKNOWLEDGED";
    case "RESOLVED":
      return "RESOLVED";
    default:
      return "UPDATED";
  }
}

/** Acknowledgement is allowed from ACTIVE only, never from RESOLVED. */
export function canAcknowledge(state: AlertState): boolean {
  return state === "ACTIVE";
}

/** Resolution is allowed from any unresolved state. */
export function canResolve(state: AlertState): boolean {
  return state === "ACTIVE" || state === "ACKNOWLEDGED";
}