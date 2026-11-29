/**
 * CloudPilot — Alert scheduler runtime factory (Phase 5.9.7.B.1)
 *
 * Assembles the production scheduler from real dependencies. Returns null when
 * disabled (persistence/evaluation off) so the caller never opens a pool or
 * touches alert tables. `stop()` drains the scheduler and closes the pool.
 */

import { Counter as PromCounter, type Registry } from "@cloudpilot/metrics";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { defaultPolicies } from "@cloudpilot/alerting";
import { AlertScheduler } from "./scheduler.js";
import { loadSchedulerConfig } from "./config.js";
import { createAlertPool, PgSqlClient, PgTransactionRunner } from "./pg-client.js";
import { PrismaIncidentStore, PrismaRuleStore } from "./stores.js";
import { createPlatformRegistry, HttpPrometheusSource } from "./prometheus-source.js";
import { createDeploymentRegistryFromDb, HttpObservationSource, RuntimeHealthSignalCollector } from "./deployment-signals.js";
import { alertScopeMatches, createCollectorRegistry } from "./adapters.js";
import { computeTargetKey } from "./target-key.js";
import type { SqlClient } from "./db.js";
import type { AlertScope } from "./domain/contracts.js";
import type { AlertLogger, AlertMetrics, Counter } from "./observability.js";

export interface AlertSchedulerHandle { stop(): Promise<void> }

function defaultRuleId(policyId: string, workspaceId: string | null) {
  const hash = createHash("sha256").update(JSON.stringify([policyId, workspaceId])).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function createAlertReconciler(sql: SqlClient, supported: ReadonlySet<string>) {
  let cursor: string | null = null;
  const policies = defaultPolicies().filter((policy) => supported.has(policy.category));

  async function provision(scope: AlertScope, workspaceId: string | null,
    projectId: string | null, deploymentId: string | null, runtimeInstanceId: string | null, runtimeGeneration: number | null) {
    for (const policy of policies) {
      if (!alertScopeMatches(policy.category, scope)) continue;
      const ruleId = defaultRuleId(policy.id, workspaceId);
      await sql.query(
        `INSERT INTO alert_rules (id,name,scope,"workspaceId",category,severity,unit,comparison,threshold,
             "thresholdUnit","recoveryThreshold","windowSeconds","requiredObservations","recoveryObservations",enabled)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,false)
         ON CONFLICT (id) DO NOTHING`,
        [ruleId, policy.name, scope, workspaceId, policy.category, policy.severity, policy.unit,
          policy.comparison ?? "GT", policy.threshold ?? 0.8, policy.thresholdUnit ?? policy.unit,
          policy.recoveryThreshold ?? 0.2, policy.windowMs / 1000, policy.requiredObservations, policy.recoveryObservations],
      );
      const key = computeTargetKey({ ruleId, scope, workspaceId, projectId, deploymentId,
        runtimeInstanceId, runtimeGeneration, signal: policy.category.toLowerCase() });
      if (!key) continue;
      await sql.query(
        `INSERT INTO alert_evaluation_states ("ruleId","targetKey",scope,"workspaceId","projectId","deploymentId",
             "runtimeInstanceId","runtimeGeneration","nextEvaluateAt")
         SELECT id,$2,scope,"workspaceId",$3,$4,$5,$6,now() FROM alert_rules
          WHERE id=$1 AND enabled AND scope=$7 AND "workspaceId" IS NOT DISTINCT FROM $8::uuid AND category=$9
         ON CONFLICT ("targetKey") DO NOTHING`,
        [ruleId, key, projectId, deploymentId, runtimeInstanceId, runtimeGeneration, scope, workspaceId, policy.category],
      );
    }
  }

  return async () => {
    await provision("PLATFORM", null, null, null, null, null);
    const batch = await sql.query(
      `SELECT d.id AS "deploymentId", d."workspaceId", d."projectId", r.id AS "runtimeId", r."runtimeAttempt"
         FROM deployments d
         JOIN LATERAL (
           SELECT id, "runtimeAttempt", status, "containerId" FROM deployment_runtime_instances
            WHERE "workspaceId"=d."workspaceId" AND "projectId"=d."projectId" AND "deploymentId"=d.id
            ORDER BY "runtimeAttempt" DESC LIMIT 1
         ) r ON true
        WHERE ($1::uuid IS NULL OR d.id > $1) AND r.status = 'RUNNING' AND r."containerId" IS NOT NULL
        ORDER BY d.id LIMIT 16`, [cursor],
    );
    for (const row of batch.rows) {
      await provision("WORKSPACE", String(row["workspaceId"]), String(row["projectId"]),
        String(row["deploymentId"]), String(row["runtimeId"]), Number(row["runtimeAttempt"]));
    }
    cursor = batch.rows.length === 16 ? String(batch.rows.at(-1)?.["deploymentId"]) : null;
  };
}

export interface StartAlertSchedulerDeps {
  env: Record<string, string | undefined>;
  /** Override for controlled scheduler replicas. Defaults to a PostgreSQL UUID. */
  ownerId?: string;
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
  const sql = new PgSqlClient(pool);
  const source = new HttpPrometheusSource(deps.env.PROMETHEUS_BASE_URL ?? "http://127.0.0.1:9090");
  let observationSource: HttpObservationSource | null = null;
  if (deps.env.CLOUDPILOT_INFRA_OBSERVATION_TOKEN_FILE) {
    try {
      observationSource = new HttpObservationSource(readFileSync(deps.env.CLOUDPILOT_INFRA_OBSERVATION_TOKEN_FILE, "utf8").trim(),
        Number(deps.env.CLOUDPILOT_INFRA_OBSERVATION_PORT ?? 9470));
    } catch {
      deps.logger.warn("alert deployment collector configuration unavailable");
    }
  }
  const platform = createPlatformRegistry(source);
  const deployment = createDeploymentRegistryFromDb(observationSource, sql);
  const health = ["DEPLOYMENT_UNHEALTHY", "CONTAINER_STOPPED", "RECOVERY_FAILED"] as const;
  const collectors = [
    ...platform.values(), ...deployment.values(),
    ...health.map((category) => new RuntimeHealthSignalCollector(category, sql)),
  ];
  const registry = createCollectorRegistry(collectors);
  const metrics = deps.registry ? createPromAlertMetrics(deps.registry) : undefined;

  const scheduler = new AlertScheduler({
    config,
    sql,
    transactions: new PgTransactionRunner(pool),
    registry,
    rules: new PrismaRuleStore(),
    incidents: new PrismaIncidentStore(),
    ownerId: deps.ownerId ?? randomUUID(),
    logger: deps.logger,
    ...(metrics ? { metrics } : {}),
    ...(/^(true|1)$/i.test(deps.env.ALERT_PROVISION_DEFAULTS?.trim() ?? "")
      ? { reconcile: createAlertReconciler(sql, new Set(collectors.map(({ category }) => category))) } : {}),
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
