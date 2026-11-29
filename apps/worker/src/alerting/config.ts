/**
 * CloudPilot — Alert scheduler configuration (Phase 5.9.7.B)
 * Self-contained (does not import the watched worker env module). All alerting
 * flags default to disabled; the scheduler only runs when persistence AND
 * evaluation are explicitly enabled.
 */
import { z } from "zod";

function booleanEnv(defaultValue: boolean) {
  return z.preprocess(
    (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
    z.enum(["true", "false", "1", "0"]).default(defaultValue ? "true" : "false")
      .transform((v) => v === "true" || v === "1"),
  );
}
const intEnv = (def: number, min: number, max: number) =>
  z.preprocess((v) => (v === undefined || v === "" ? def : Number(v)), z.number().int().min(min).max(max));

const schema = z.object({
  ALERT_PERSISTENCE_ENABLED: booleanEnv(false),
  ALERT_EVALUATION_ENABLED: booleanEnv(false),
  ALERT_API_ENABLED: booleanEnv(false),
  ALERT_SCHEDULER_INTERVAL_MS: intEnv(15_000, 1_000, 300_000),
  ALERT_SCHEDULER_BATCH_SIZE: intEnv(16, 1, 64),
  ALERT_SCHEDULER_CONCURRENCY: intEnv(4, 1, 16),
  ALERT_SCHEDULER_LEASE_MS: intEnv(60_000, 5_000, 600_000),
  ALERT_SCHEDULER_MAX_ATTEMPTS: intEnv(5, 1, 10),
});

export type SchedulerConfig = Readonly<{
  persistenceEnabled: boolean;
  evaluationEnabled: boolean;
  apiEnabled: boolean;
  intervalMs: number;
  batchSize: number;
  concurrency: number;
  leaseMs: number;
  maxAttempts: number;
  /** The scheduler runs only when persistence and evaluation are both enabled. */
  enabled: boolean;
}>;

export function loadSchedulerConfig(source: Record<string, string | undefined> = process.env): SchedulerConfig {
  const p = schema.parse(source);
  return Object.freeze({
    persistenceEnabled: p.ALERT_PERSISTENCE_ENABLED,
    evaluationEnabled: p.ALERT_EVALUATION_ENABLED,
    apiEnabled: p.ALERT_API_ENABLED,
    intervalMs: p.ALERT_SCHEDULER_INTERVAL_MS,
    batchSize: p.ALERT_SCHEDULER_BATCH_SIZE,
    concurrency: p.ALERT_SCHEDULER_CONCURRENCY,
    leaseMs: p.ALERT_SCHEDULER_LEASE_MS,
    maxAttempts: p.ALERT_SCHEDULER_MAX_ATTEMPTS,
    enabled: p.ALERT_PERSISTENCE_ENABLED && p.ALERT_EVALUATION_ENABLED,
  });
}