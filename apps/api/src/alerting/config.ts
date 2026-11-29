/**
 * CloudPilot — Alerting configuration (Phase 5.9.7.A)
 *
 * Validated, immutable feature flags following the monitoring config
 * convention. All alerting capabilities are disabled by default and are never
 * enabled in the running services or the root `.env` by this phase.
 *
 * - ALERT_PERSISTENCE_ENABLED: may read/write alert tables.
 * - ALERT_EVALUATION_ENABLED: the scheduler may evaluate rules (depends on persistence).
 * - ALERT_API_ENABLED: authenticated alert HTTP routes may be served.
 */

import { z } from "zod";

function emptyToUndefined(value: unknown): unknown {
  if (typeof value === "string" && value.trim().length === 0) return undefined;
  return value;
}

function booleanEnv(defaultValue: boolean) {
  return z.preprocess(
    (value) => {
      const normalized = emptyToUndefined(value);
      return typeof normalized === "string" ? normalized.trim().toLowerCase() : normalized;
    },
    z.enum(["true", "false", "1", "0"]).default(defaultValue ? "true" : "false")
      .transform((value) => value === "true" || value === "1"),
  );
}

const schema = z.object({
  ALERT_PERSISTENCE_ENABLED: booleanEnv(false),
  ALERT_EVALUATION_ENABLED: booleanEnv(false),
  ALERT_API_ENABLED: booleanEnv(false),
});

export type AlertConfig = Readonly<{
  persistenceEnabled: boolean;
  evaluationEnabled: boolean;
  apiEnabled: boolean;
}>;

export function loadAlertConfig(source: Record<string, string | undefined> = process.env): AlertConfig {
  const parsed = schema.parse(source);
  return Object.freeze({
    persistenceEnabled: parsed.ALERT_PERSISTENCE_ENABLED,
    evaluationEnabled: parsed.ALERT_EVALUATION_ENABLED,
    apiEnabled: parsed.ALERT_API_ENABLED,
  });
}