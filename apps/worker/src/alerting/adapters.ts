/**
 * CloudPilot — Alert signal collectors (Phase 5.9.7.B)
 *
 * Adapters turn a resource identity into typed metric observations for the pure
 * evaluator. They perform the only external reads in the scheduler and hold no
 * transaction. Missing, unavailable or uncomputable data yields `available:false`
 * with a reason and zero observations — never a fabricated zero. `currentState`
 * (incident state) is supplied by the scheduler, not the collector.
 */

import type { AlertCategory, MetricObservation } from "./domain/contracts.js";

export interface CollectedSignal {
  signal: string;
  observations: MetricObservation[];
  identityKey: string | null;
  available: boolean;
  reason: string | null;
  containerId?: string;
  healthGeneration?: number;
}

export interface CollectScope {
  workspaceId: string | null;
  projectId: string | null;
  deploymentId: string | null;
}

export interface CollectInput {
  runtimeInstanceId: string | null;
  windowMs: number;
  nowMs: number;
  /** Resource scope of the evaluation target (used by deployment collectors). */
  scope?: CollectScope | null;
}

export interface SignalCollector {
  readonly category: AlertCategory;
  collect(input: CollectInput): Promise<CollectedSignal>;
}

export function unavailableSignal(signal: string, reason: string): CollectedSignal {
  return { signal, observations: [], identityKey: null, available: false, reason };
}

export interface CpuSample { timestampMs: number; cpuNs: number }
export interface CpuHistorySource {
  readHistory(runtimeInstanceId: string, fromMs: number, toMs: number): Promise<CpuSample[]>;
}

export interface MemorySample { timestampMs: number; usageBytes: number; limitBytes: number }
export interface MemoryCurrentSource {
  readCurrent(runtimeInstanceId: string): Promise<MemorySample | null>;
}

/** Convert cumulative CPU nanoseconds into per-sample percentage points. */
export function cpuPercentages(samples: readonly CpuSample[]): MetricObservation[] {
  const sorted = [...samples].sort((a, b) => a.timestampMs - b.timestampMs);
  const out: MetricObservation[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    const elapsedMs = cur.timestampMs - prev.timestampMs;
    if (elapsedMs <= 0) continue;
    const deltaNs = cur.cpuNs - prev.cpuNs;
    if (deltaNs < 0) continue; // counter reset — not a measurement
    out.push({ timestampMs: cur.timestampMs, value: (deltaNs / (elapsedMs * 1_000_000)) * 100 });
  }
  return out;
}

/** Normalize memory usage to a 0..1 ratio, or null when the limit is unknown. */
export function memoryRatio(sample: MemorySample): number | null {
  if (!(sample.limitBytes > 0)) return null;
  return sample.usageBytes / sample.limitBytes;
}

export class CpuSignalCollector implements SignalCollector {
  readonly category = "CPU_HIGH" as const;
  constructor(private readonly source: CpuHistorySource) {}
  async collect(input: CollectInput): Promise<CollectedSignal> {
    const signal = "cpu";
    if (input.runtimeInstanceId === null) return unavailableSignal(signal, "no runtime instance");
    const samples = await this.source.readHistory(input.runtimeInstanceId, input.nowMs - input.windowMs, input.nowMs);
    return { signal, observations: cpuPercentages(samples), identityKey: input.runtimeInstanceId, available: true, reason: null };
  }
}

export class MemorySignalCollector implements SignalCollector {
  readonly category = "MEMORY_HIGH" as const;
  constructor(private readonly source: MemoryCurrentSource) {}
  async collect(input: CollectInput): Promise<CollectedSignal> {
    const signal = "memory";
    if (input.runtimeInstanceId === null) return unavailableSignal(signal, "no runtime instance");
    const sample = await this.source.readCurrent(input.runtimeInstanceId);
    if (sample === null) return unavailableSignal(signal, "no current sample");
    const ratio = memoryRatio(sample);
    if (ratio === null) return unavailableSignal(signal, "unknown memory limit");
    return { signal, observations: [{ timestampMs: sample.timestampMs, value: ratio }], identityKey: input.runtimeInstanceId, available: true, reason: null };
  }
}

export type CollectorRegistry = ReadonlyMap<AlertCategory, SignalCollector>;

export function createCollectorRegistry(collectors: readonly SignalCollector[]): CollectorRegistry {
  const map = new Map<AlertCategory, SignalCollector>();
  for (const collector of collectors) map.set(collector.category, collector);
  return map;
}

export function resolveCollector(registry: CollectorRegistry, category: AlertCategory): SignalCollector | null {
  return registry.get(category) ?? null;
}
export function alertScopeMatches(category: string, scope: string): boolean {
  switch (category) {
    case "WORKER_UNAVAILABLE":
    case "POSTGRESQL_UNAVAILABLE":
    case "REDIS_UNAVAILABLE":
    case "MONITORING_DATA_STALE":
      return scope === "PLATFORM";
    case "CPU_HIGH":
    case "MEMORY_HIGH":
    case "DEPLOYMENT_UNHEALTHY":
    case "CONTAINER_STOPPED":
    case "RECOVERY_FAILED":
      return scope === "WORKSPACE";
    default:
      return false;
  }
}
