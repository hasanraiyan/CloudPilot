/**
 * CloudPilot — Alert scheduler observability (Phase 5.9.7.B)
 *
 * Pure in-process counters and a minimal logger interface. No metrics backend,
 * timer or I/O is referenced here; a real sink can read `snapshotMetrics` on an
 * interval. Counters are monotonic and never reset except by re-creation.
 */

export interface Counter {
  inc(amount?: number): void;
  readonly value: number;
}

export interface AlertMetrics {
  ticksTotal: Counter;
  targetsClaimed: Counter;
  targetsSkipped: Counter;
  evaluations: Counter;
  opened: Counter;
  updated: Counter;
  resolved: Counter;
  insufficient: Counter;
  staleWrites: Counter;
  ruleChanges: Counter;
  failures: Counter;
}

function counter(): Counter {
  let count = 0;
  return {
    inc(amount = 1) { count += amount; },
    get value() { return count; },
  };
}

export function createAlertMetrics(): AlertMetrics {
  return {
    ticksTotal: counter(),
    targetsClaimed: counter(),
    targetsSkipped: counter(),
    evaluations: counter(),
    opened: counter(),
    updated: counter(),
    resolved: counter(),
    insufficient: counter(),
    staleWrites: counter(),
    ruleChanges: counter(),
    failures: counter(),
  };
}

export function snapshotMetrics(metrics: AlertMetrics): Record<string, number> {
  return {
    ticksTotal: metrics.ticksTotal.value,
    targetsClaimed: metrics.targetsClaimed.value,
    targetsSkipped: metrics.targetsSkipped.value,
    evaluations: metrics.evaluations.value,
    opened: metrics.opened.value,
    updated: metrics.updated.value,
    resolved: metrics.resolved.value,
    insufficient: metrics.insufficient.value,
    staleWrites: metrics.staleWrites.value,
    ruleChanges: metrics.ruleChanges.value,
    failures: metrics.failures.value,
  };
}

export interface AlertLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

/** A no-op logger for tests and disabled mode. */
export function nullLogger(): AlertLogger {
  const noop = (_message: string, _meta?: Record<string, unknown>): void => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}