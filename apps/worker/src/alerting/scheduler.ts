/**
 * CloudPilot — Distributed alert scheduler runtime (Phase 5.9.7.B)
 *
 * Coordinates the per-tick pipeline: discover due targets, claim a lease,
 * collect signals (the only external I/O, outside any transaction), evaluate
 * with the pure domain, then persist inside one fencing-guarded transaction.
 *
 * Guarantees:
 *  - Disabled unless persistence AND evaluation are enabled (config.enabled).
 *  - No overlapping ticks: a tick in flight makes the next return `busy`.
 *  - Bounded concurrency across targets; one target per owner via lease.
 *  - Failures release the lease and back off with capped exponential delay.
 *  - Stale/rule-changed writes roll back and are counted, never partially applied.
 *  - stop() clears the timer and drains the in-flight tick (bounded).
 */

import type { AlertRule, AlertState, FingerprintParts, MetricObservation } from "./domain/contracts.js";
import { alertFingerprint } from "./domain/fingerprint.js";
import { evaluate, freshState } from "./domain/evaluate.js";
import type { SchedulerConfig } from "./config.js";
import type { SqlClient, TransactionRunner } from "./db.js";
import {
  claimLease, findDueTargets, parkTarget, recordFailure, type ClaimedLease, type DueTarget,
} from "./leases.js";
import {
  persistDecision, RuleChangedError, StaleLeaseError, type PersistInput,
} from "./persistence.js";
import {
  alertScopeMatches, resolveCollector, unavailableSignal, type CollectedSignal, type CollectorRegistry,
} from "./adapters.js";
import {
  createAlertMetrics, nullLogger, type AlertLogger, type AlertMetrics,
} from "./observability.js";

export interface RuleStore {
  getRule(ruleId: string): Promise<AlertRule | null>;
}
export interface IncidentStore {
  currentState(fingerprint: string): Promise<AlertState | null>;
}
export interface Clock {
  now(): number;
}

export interface SchedulerDeps {
  config: SchedulerConfig;
  sql: SqlClient;
  transactions: TransactionRunner;
  registry: CollectorRegistry;
  rules: RuleStore;
  incidents: IncidentStore;
  ownerId: string;
  clock?: Clock;
  metrics?: AlertMetrics;
  logger?: AlertLogger;
  /** Base/cap for failure backoff (defaults 15s / 5m). */
  backoffBaseMs?: number;
  backoffCapMs?: number;
  reconcile?: () => Promise<void>;
}

export type TargetOutcome =
  | { outcome: "claimed"; decision: string }
  | { outcome: "skipped" }
  | { outcome: "no_rule" }
  | { outcome: "stale" }
  | { outcome: "rule_changed" }
  | { outcome: "failure" };

export interface TickResult {
  ran: boolean;
  reason: "ok" | "disabled" | "busy";
  discovered: number;
  claimed: number;
  evaluated: number;
  opened: number;
  updated: number;
  resolved: number;
  insufficient: number;
  stale: number;
  ruleChanges: number;
  failures: number;
}

const DEFAULT_BACKOFF_BASE_MS = 15_000;
const DEFAULT_BACKOFF_CAP_MS = 300_000;
const MAX_SAMPLES = 10_000;

export function mergeObservationHistory(
  collected: CollectedSignal, previous: ClaimedLease, cutoff: number, now: number,
  maxAge: number,
) {
  const prior = previous.history;
  const identity = collected.identityKey;
  const stale = { identity, observations: [] as MetricObservation[], hasNew: false };
  if (!collected.available || collected.observations.length > MAX_SAMPLES) return stale;
  const watermark = previous.lastObservationMs ?? -Infinity;
  const history = new Map<number, MetricObservation>();
  if (prior && prior.identity === identity) {
    for (const sample of prior.observations) {
      if (sample.timestampMs > cutoff && sample.timestampMs <= now) history.set(sample.timestampMs, sample);
    }
  }
  let latest = -Infinity;
  let hasNew = false;
  const freshValues = new Map<number, number | null>();
  for (const sample of collected.observations) {
    if (!Number.isFinite(sample.timestampMs) || sample.timestampMs > now ||
        (sample.value !== null && !Number.isFinite(sample.value))) return stale;
    if (sample.timestampMs <= cutoff) continue;
    if (freshValues.has(sample.timestampMs) && freshValues.get(sample.timestampMs) !== sample.value) return stale;
    freshValues.set(sample.timestampMs, sample.value);
    const existing = history.get(sample.timestampMs);
    if (existing && existing.value !== sample.value) return stale;
    if (sample.value === null) continue;
    latest = Math.max(latest, sample.timestampMs);
    if (sample.timestampMs <= watermark) continue;
    hasNew = true;
    history.set(sample.timestampMs, sample);
  }
  if (now - latest > maxAge) return stale;
  const observations = [...history.values()].sort((a, b) => a.timestampMs - b.timestampMs).slice(-MAX_SAMPLES);
  return { identity, observations, hasNew };
}

async function runPool<T>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      await fn(items[index]!);
    }
  };
  const size = Math.max(1, Math.min(concurrency, items.length));
  const outcomes = await Promise.allSettled(Array.from({ length: size }, () => worker()));
  const failure = outcomes.find((outcome) => outcome.status === "rejected");
  if (failure) throw failure.reason;
}

export class AlertScheduler {
  private readonly config: SchedulerConfig;
  private readonly sql: SqlClient;
  private readonly transactions: TransactionRunner;
  private readonly registry: CollectorRegistry;
  private readonly rules: RuleStore;
  private readonly incidents: IncidentStore;
  private readonly ownerId: string;
  private readonly clock: Clock;
  private readonly metrics: AlertMetrics;
  private readonly logger: AlertLogger;
  private readonly backoffBaseMs: number;
  private readonly backoffCapMs: number;
  private readonly reconcile: (() => Promise<void>) | undefined;

  private timer: ReturnType<typeof setInterval> | null = null;
  private current: Promise<TickResult> | null = null;
  private stopping = false;

  constructor(deps: SchedulerDeps) {
    this.config = deps.config;
    this.sql = deps.sql;
    this.transactions = deps.transactions;
    this.registry = deps.registry;
    this.rules = deps.rules;
    this.incidents = deps.incidents;
    this.ownerId = deps.ownerId;
    this.clock = deps.clock ?? { now: () => Date.now() };
    this.metrics = deps.metrics ?? createAlertMetrics();
    this.logger = deps.logger ?? nullLogger();
    this.backoffBaseMs = deps.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.backoffCapMs = deps.backoffCapMs ?? DEFAULT_BACKOFF_CAP_MS;
    this.reconcile = deps.reconcile;
  }

  get enabled(): boolean { return this.config.enabled; }

  start(): void {
    if (!this.config.enabled) {
      this.logger.info("alert scheduler disabled (persistence/evaluation off)");
      return;
    }
    if (this.timer !== null || this.stopping) return;
    this.logger.info("alert scheduler started", { intervalMs: this.config.intervalMs, concurrency: this.config.concurrency });
    this.timer = setInterval(() => {
      if (this.stopping || this.current !== null) return;
      void this.runOnce().catch(() => this.logger.error("alert scheduler tick rejected"));
    }, this.config.intervalMs);
    if (typeof this.timer.unref === "function") this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.current !== null) {
      try { await this.current; } catch { /* logged in runOnce */ }
    }
  }

  /** Run a single scheduling tick. Safe to call directly in tests. */
  async runOnce(): Promise<TickResult> {
    const empty = (reason: TickResult["reason"]): TickResult => ({
      ran: reason === "ok", reason, discovered: 0, claimed: 0, evaluated: 0,
      opened: 0, updated: 0, resolved: 0, insufficient: 0, stale: 0, ruleChanges: 0, failures: 0,
    });
    if (!this.config.enabled) return empty("disabled");
    if (this.current || this.stopping) return empty("busy");
    this.current = this.tick(empty("ok")).finally(() => { this.current = null; });
    return this.current;
  }

  private async tick(result: TickResult): Promise<TickResult> {
    this.metrics.ticksTotal.inc();
    try {
      await this.reconcile?.();
      const targets = await findDueTargets(this.sql, this.config.batchSize);
      result.discovered = targets.length;
      await runPool(targets, this.config.concurrency, async (target) => {
        const outcome = await this.processTarget(target);
        switch (outcome.outcome) {
          case "skipped": break;
          case "no_rule": result.failures += 1; break;
          case "stale": result.stale += 1; break;
          case "rule_changed": result.ruleChanges += 1; break;
          case "failure": result.failures += 1; break;
          case "claimed":
            result.claimed += 1;
            if (outcome.decision === "OPEN") result.opened += 1;
            else if (outcome.decision === "UPDATE") result.updated += 1;
            else if (outcome.decision === "RESOLVE") result.resolved += 1;
            else if (outcome.decision === "INSUFFICIENT_DATA") result.insufficient += 1;
            break;
        }
      });
    } catch (error) {
      result.failures += 1;
      this.logger.error("alert scheduler tick failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
        errorCode: typeof error === "object" && error !== null && "code" in error
          ? String(error.code)
          : "UNKNOWN",
      });
    }
    return result;
  }

  private async processTarget(target: DueTarget): Promise<TargetOutcome> {
    const claimed = await claimLease(this.sql, target.targetKey, this.ownerId, this.config.leaseMs);
    if (claimed === null) {
      this.metrics.targetsSkipped.inc();
      return { outcome: "skipped" };
    }
    this.metrics.targetsClaimed.inc();
    try {
      const rule = await this.rules.getRule(target.ruleId);
      if (rule === null) {
        // Rule missing/deleted: park the target instead of spinning on it.
        await parkTarget(this.sql, target.targetKey, this.ownerId, claimed.leaseToken);
        return { outcome: "no_rule" };
      }
      if (!rule.enabled || rule.scope !== target.scope || !alertScopeMatches(rule.category, target.scope) ||
          (rule.projectId && rule.projectId !== target.projectId) ||
          (target.scope === "WORKSPACE"
            ? !target.workspaceId || !target.projectId || !target.deploymentId || !target.runtimeInstanceId ||
              target.runtimeGeneration === null
            : !!(target.workspaceId || target.projectId || target.deploymentId || target.runtimeInstanceId ||
              target.runtimeGeneration !== null))) {
        await parkTarget(this.sql, target.targetKey, this.ownerId, claimed.leaseToken);
        return { outcome: "rule_changed" };
      }
      const collected = await this.collect(rule, target, this.clock.now());
      const nowMs = this.clock.now();
      const history = mergeObservationHistory(collected, claimed, nowMs - rule.windowMs, nowMs,
        Math.max(1, Math.floor(rule.windowMs / rule.requiredObservations)));
      const parts: FingerprintParts = {
        ruleId: rule.id,
        scope: target.scope,
        workspaceId: target.workspaceId,
        projectId: target.projectId,
        deploymentId: target.deploymentId,
        runtimeInstanceId: target.runtimeInstanceId,
        runtimeGeneration: target.runtimeGeneration,
        signal: collected.signal,
      };
      const fingerprint = alertFingerprint(parts);
      const currentState = fingerprint === null ? null : await this.incidents.currentState(fingerprint);
      const previous = freshState(collected.identityKey);
      const outcome = evaluate({
        rule,
        observations: history.hasNew ? history.observations : [],
        previous,
        nowMs,
        identityKey: collected.identityKey,
        currentState,
      });
      this.metrics.evaluations.inc();
      this.countDecision(outcome.decision.kind);

      const input: PersistInput = {
        targetKey: target.targetKey,
        ownerId: this.ownerId,
        leaseToken: claimed.leaseToken,
        fencingToken: claimed.fencingToken,
        ruleId: rule.id,
        scope: target.scope,
        workspaceId: target.workspaceId,
        projectId: target.projectId,
        deploymentId: target.deploymentId,
        runtimeInstanceId: target.runtimeInstanceId,
        runtimeGeneration: target.runtimeGeneration,
        category: rule.category,
        unit: rule.unit,
        severity: rule.severity,
        fingerprint,
        decision: outcome.decision,
        nextState: outcome.state,
        counted: history.observations.length,
        observationHistory: { identity: history.identity, observations: history.observations },
        ...(collected.containerId ? { containerId: collected.containerId } : {}),
        ...(collected.healthGeneration !== undefined ? { healthGeneration: collected.healthGeneration } : {}),
        intervalMs: this.config.intervalMs,
      };
      await this.transactions.run((tx) => persistDecision(tx, input, nowMs));
      return { outcome: "claimed", decision: outcome.decision.kind };
    } catch (error) {
      if (error instanceof StaleLeaseError) {
        this.metrics.staleWrites.inc();
        return { outcome: "stale" };
      }
      if (error instanceof RuleChangedError) {
        await parkTarget(this.sql, target.targetKey, this.ownerId, claimed.leaseToken);
        this.metrics.ruleChanges.inc();
        return { outcome: "rule_changed" };
      }
      this.metrics.failures.inc();
      this.logger.warn("alert target evaluation failed", { targetKey: target.targetKey });
      await recordFailure(this.sql, target.targetKey, this.ownerId, claimed.leaseToken, this.backoffBaseMs, this.backoffCapMs, this.config.maxAttempts);
      return { outcome: "failure" };
    }
  }

  private async collect(rule: AlertRule, target: DueTarget, nowMs: number): Promise<CollectedSignal> {
    const collector = resolveCollector(this.registry, rule.category);
    if (collector === null) return unavailableSignal(rule.category.toLowerCase(), "no collector registered");
    return collector.collect({
      runtimeInstanceId: target.runtimeInstanceId,
      windowMs: rule.windowMs,
      nowMs,
      scope: { workspaceId: target.workspaceId, projectId: target.projectId, deploymentId: target.deploymentId },
    });
  }

  private countDecision(kind: string): void {
    if (kind === "OPEN") this.metrics.opened.inc();
    else if (kind === "UPDATE") this.metrics.updated.inc();
    else if (kind === "RESOLVE") this.metrics.resolved.inc();
    else if (kind === "INSUFFICIENT_DATA") this.metrics.insufficient.inc();
  }

}
