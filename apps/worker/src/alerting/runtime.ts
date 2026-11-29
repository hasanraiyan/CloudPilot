/**
 * CloudPilot — Alert scheduler runtime factory (Phase 5.9.7.B.1)
 *
 * Assembles the production scheduler from real dependencies. Returns null when
 * disabled (persistence/evaluation off) so the caller never opens a pool or
 * touches alert tables. `stop()` drains the scheduler and closes the pool.
 */

import { Counter as PromCounter, type Registry } from "@cloudpilot/metrics";
import { AlertScheduler } from "./scheduler.js";
import { loadSchedulerConfig } from "./config.js";
import { createAlertPool, PgSqlClient, PgTransactionRunner } from "./pg-client.js";
import { PrismaIncidentStore, PrismaRuleStore } from "./stores.js";
import { createPlatformRegistry, HttpPrometheusSource } from "./prometheus-source.js";
import type { AlertLogger, AlertMetrics, Counter } from "./observability.js";

export interface AlertSchedulerHandle { stop(): Promise<void> }

export interface StartAlertSchedulerDeps {
  env: Record<string, string | undefined>;
  ownerId: string;
  logger: AlertLogger;
  /** Existing worker prom-client registry; counters are registered when set. */
  registry?: Registry;
}

function promCounter(registry: Registry, name: string, help: string): Counter {
  const counter = new PromCounter({ name, help, registers: [registry] });
  return { inc: (amount = 1) => { counter.inc(amount); }, get value() { return 0; } };
}

export function createPromAlertMetrics(registry: Registry): AlertMetrics {
  const c = (name: string, help: string) => promCounter(registry, name, help);
  return {
    ticksTotal: c("cloudpilot_alert_scheduler_ticks_total", "Alert scheduler ticks"),
    targetsClaimed: c("cloudpilot_alert_targets_claimed_total", "Targets claimed"),
    targetsSkipped: c("cloudpilot_alert_targets_skipped_total", "Targets skipped (held lease)"),
    evaluations: c("cloudpilot_alert_evaluations_total", "Evaluations"),
    opened: c("cloudpilot_alert_opened_total", "Incidents opened"),
    updated: c("cloudpilot_alert_updated_total", "Incidents updated"),
    resolved: c("cloudpilot_alert_resolved_total", "Incidents resolved"),
    insufficient: c("cloudpilot_alert_insufficient_total", "Insufficient-data decisions"),
    staleWrites: c("cloudpilot_alert_stale_writes_total", "Rejected stale writes"),
    ruleChanges: c("cloudpilot_alert_rule_changes_total", "Rule identity changes"),
    failures: c("cloudpilot_alert_failures_total", "Evaluation failures"),
  };
}

export function startAlertScheduler(deps: StartAlertSchedulerDeps): AlertSchedulerHandle | null {
  const config = loadSchedulerConfig(deps.env);
  if (!config.enabled) return null;

  const databaseUrl = deps.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required for the alert scheduler");

  const pool = createAlertPool(databaseUrl);
  const source = new HttpPrometheusSource(deps.env.PROMETHEUS_BASE_URL ?? "http://127.0.0.1:9090");
  const metrics = deps.registry ? createPromAlertMetrics(deps.registry) : undefined;

  const scheduler = new AlertScheduler({
    config,
    sql: new PgSqlClient(pool),
    transactions: new PgTransactionRunner(pool),
    registry: createPlatformRegistry(source),
    rules: new PrismaRuleStore(),
    incidents: new PrismaIncidentStore(),
    ownerId: deps.ownerId,
    logger: deps.logger,
    ...(metrics ? { metrics } : {}),
  });
  scheduler.start();

  let stopped = false;
  return {
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await scheduler.stop();
      await pool.end();
    },
  };
}