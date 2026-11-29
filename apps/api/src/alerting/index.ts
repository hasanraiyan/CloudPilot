/**
 * CloudPilot — Alerting barrel (API).
 * Domain is the shared @cloudpilot/alerting package (Phase 5.9.7.B.1);
 * configuration remains API-specific.
 */
export * from "@cloudpilot/alerting";
export { loadAlertConfig, type AlertConfig } from "./config.js";