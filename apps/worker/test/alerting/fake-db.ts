import { randomUUID } from "node:crypto";
import type { SqlClient, SqlResult, SqlRow } from "../../src/alerting/db.ts";

export interface EvalRow {
  targetKey: string;
  ruleId: string;
  scope: "PLATFORM" | "WORKSPACE";
  workspaceId: string | null;
  projectId: string | null;
  deploymentId: string | null;
  runtimeInstanceId: string | null;
  runtimeGeneration: number | null;
  lastObservationKey: string | null;
  lastObservationAt: string | null;
  observationHistory?: unknown;
  breachStreak: number;
  recoveryStreak: number;
  consecutiveObservations: number;
  lastEvaluatedAt: string | null;
  nextEvaluateAt: number;
  leaseOwnerId: string | null;
  leaseToken: string | null;
  leaseExpiresAt: number | null;
  fencingToken: bigint;
  failureCount: number;
  lastErrorAt: string | null;
}

export interface RuleRow {
  id: string;
  name: string;
  scope: "PLATFORM" | "WORKSPACE";
  workspaceId: string | null;
  projectId: string | null;
  category: string;
  unit: string;
  severity: string;
  comparison: string | null;
  threshold: number | null;
  thresholdUnit: string | null;
  recoveryThreshold: number | null;
  windowSeconds: number;
  requiredObservations: number;
  recoveryObservations: number;
  enabled: boolean;
}

export interface IncidentRow {
  id: string;
  ruleId: string;
  fingerprint: string;
  scope: string;
  state: "ACTIVE" | "ACKNOWLEDGED" | "RESOLVED";
  occurrenceCount: number;
  latestValue: number | null;
  latestUnit: string | null;
  resolvedAt: string | null;
  resolutionReason: string | null;
}

export interface EventRow { id: string; incidentId: string; type: string; metadata: unknown }
export interface DeploymentRow { id: string; workspaceId: string | null; projectId: string | null }
export interface RuntimeRow { id: string; workspaceId: string | null; projectId: string | null; deploymentId: string | null; runtimeAttempt: number }

interface Snapshot {
  evalRows: Map<string, EvalRow>;
  rules: Map<string, RuleRow>;
  incidents: IncidentRow[];
  events: EventRow[];
  deployments: Map<string, DeploymentRow>;
  runtimes: Map<string, RuntimeRow>;
  incidentSeq: number;
  eventSeq: number;
}

const now = (): number => Date.now();
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const clone = <T>(value: T): T => structuredClone(value);

export class FakeDb implements SqlClient {
  evalRows = new Map<string, EvalRow>();
  rules = new Map<string, RuleRow>();
  incidents: IncidentRow[] = [];
  events: EventRow[] = [];
  deployments = new Map<string, DeploymentRow>();
  runtimes = new Map<string, RuntimeRow>();
  incidentSeq = 0;
  eventSeq = 0;
  private snapshot: Snapshot | null = null;
  readonly log: string[] = [];

  addRule(rule: RuleRow): void { this.rules.set(rule.id, rule); }
  addEval(row: EvalRow): void { this.evalRows.set(row.targetKey, row); }
  addDeployment(row: DeploymentRow): void { this.deployments.set(row.id, row); }
  addRuntime(row: RuntimeRow): void { this.runtimes.set(row.id, row); }

  private takeSnapshot(): void {
    this.snapshot = {
      evalRows: new Map(clone([...this.evalRows])),
      rules: new Map(clone([...this.rules])),
      incidents: clone(this.incidents),
      events: clone(this.events),
      deployments: new Map(clone([...this.deployments])),
      runtimes: new Map(clone([...this.runtimes])),
      incidentSeq: this.incidentSeq,
      eventSeq: this.eventSeq,
    };
  }
  private restore(): void {
    if (!this.snapshot) return;
    this.evalRows = this.snapshot.evalRows;
    this.rules = this.snapshot.rules;
    this.incidents = this.snapshot.incidents;
    this.events = this.snapshot.events;
    this.deployments = this.snapshot.deployments;
    this.runtimes = this.snapshot.runtimes;
    this.incidentSeq = this.snapshot.incidentSeq;
    this.eventSeq = this.snapshot.eventSeq;
    this.snapshot = null;
  }
  private commit(): void { this.snapshot = null; }

  async query(text: string, params: readonly unknown[]): Promise<SqlResult> {
    this.log.push(text);
    const p = params as unknown[];
    const t = now();
    const ok = (rows: SqlRow[]): SqlResult => ({ rows, rowCount: rows.length });

    if (text.startsWith("BEGIN")) { this.takeSnapshot(); return ok([]); }
    if (text.startsWith("COMMIT")) { this.commit(); return ok([]); }
    if (text.startsWith("ROLLBACK")) { this.restore(); return ok([]); }

    // Rule revalidation
    if (text.includes('FROM "alert_rules"')) {
      const rule = this.rules.get(String(p[0]));
      if (!rule) return ok([]);
      return ok([{ scope: rule.scope, workspaceId: rule.workspaceId, projectId: rule.projectId,
        category: rule.category, unit: rule.unit, enabled: rule.enabled }]);
    }

    // Ownership: deployment
    if (text.includes('FROM "deployments"')) {
      const row = this.deployments.get(String(p[0]));
      return row ? ok([{ workspaceId: row.workspaceId, projectId: row.projectId }]) : ok([]);
    }
    // Ownership: runtime instance
    if (text.includes('FROM "deployment_runtime_instances"')) {
      const row = [...this.runtimes.values()].filter((r) => r.workspaceId === p[0] && r.projectId === p[1] && r.deploymentId === p[2])
        .sort((a, b) => b.runtimeAttempt - a.runtimeAttempt)[0];
      return row ? ok([{ ...row }]) : ok([]);
    }

    // Lease revalidation
    if (text.includes('SELECT "leaseOwnerId"')) {
      const row = this.evalRows.get(String(p[0]));
      if (!row) return ok([]);
      return ok([{ leaseOwnerId: row.leaseOwnerId, leaseToken: row.leaseToken,
        fencingToken: row.fencingToken.toString(), leaseExpiresAt: row.leaseExpiresAt,
        lastObservationKey: row.lastObservationKey }]);
    }

    // Due target discovery
    if (text.includes('SELECT s."targetKey"') && text.includes("nextEvaluateAt")) {
      const limit = Number(p[0]);
      const due = [...this.evalRows.values()]
        .filter((r) => r.nextEvaluateAt <= t && (r.leaseExpiresAt === null || r.leaseExpiresAt <= t))
        .sort((a, b) => a.nextEvaluateAt - b.nextEvaluateAt)
        .slice(0, limit);
      return ok(due.map((r) => ({
        targetKey: r.targetKey, ruleId: r.ruleId, scope: r.scope, workspaceId: r.workspaceId,
        projectId: r.projectId, deploymentId: r.deploymentId, runtimeInstanceId: r.runtimeInstanceId,
        runtimeGeneration: r.runtimeGeneration,
      })));
    }

    // Claim lease
    if (text.includes('RETURNING "leaseToken", "fencingToken"')) {
      const row = this.evalRows.get(String(p[0]));
      if (!row) return ok([]);
      if (row.nextEvaluateAt > t || (row.leaseExpiresAt !== null && row.leaseExpiresAt > t)) return ok([]);
      row.leaseOwnerId = String(p[1]);
      row.leaseToken = randomUUID();
      row.leaseExpiresAt = t + Number(p[2]);
      row.fencingToken += 1n;
      return ok([{ leaseToken: row.leaseToken, fencingToken: row.fencingToken.toString(),
        observationHistory: row.observationHistory, lastObservationAt: row.lastObservationAt ? new Date(row.lastObservationAt) : null }]);
    }

    // Renew lease
    if (text.includes('AND "leaseExpiresAt" > now()')) {
      const row = this.evalRows.get(String(p[0]));
      if (!row || row.leaseOwnerId !== String(p[1]) || row.leaseToken !== String(p[2]) ||
          row.leaseExpiresAt === null || row.leaseExpiresAt <= t) return ok([]);
      row.leaseExpiresAt = t + Number(p[3]);
      return ok([{ id: "renewed" }]);
    }

    // Park target (missing rule)
    if (text.includes('SET "nextEvaluateAt" = now() + interval')) {
      const row = this.evalRows.get(String(p[0]));
      if (row && row.leaseOwnerId === String(p[1]) && row.leaseToken === String(p[2])) {
        row.nextEvaluateAt = t + 24 * 60 * 60 * 1000;
        row.leaseOwnerId = null; row.leaseToken = null; row.leaseExpiresAt = null;
      }
      return ok([]);
    }

    // Record failure (backoff + maxAttempts park)
    if (text.includes('"failureCount" = "failureCount" + 1')) {
      const row = this.evalRows.get(String(p[0]));
      if (!row || row.leaseOwnerId !== String(p[1]) || row.leaseToken !== String(p[2])) return ok([]);
      row.failureCount += 1;
      row.lastErrorAt = iso(t);
      const base = Number(p[3]);
      const cap = Number(p[4]);
      const maxAttempts = Number(p[5]);
      if (row.failureCount > maxAttempts) {
        row.nextEvaluateAt = t + 24 * 60 * 60 * 1000;
      } else {
        row.nextEvaluateAt = t + Math.min(cap, base * 2 ** Math.min(row.failureCount, 10));
      }
      row.leaseOwnerId = null; row.leaseToken = null; row.leaseExpiresAt = null;
      return ok([{ id: row.targetKey }]);
    }

    // Advance state + release (fencing guarded)
    if (text.includes('"breachStreak" = CASE')) {
      const row = this.evalRows.get(String(p[0]));
      if (!row || row.leaseOwnerId !== String(p[7]) || row.leaseToken !== String(p[8]) ||
          row.fencingToken !== BigInt(String(p[9]))) return ok([]);
      if (!p[11]) {
        row.breachStreak = Number(p[1]);
        row.recoveryStreak = Number(p[2]);
        row.consecutiveObservations = Number(p[3]);
      }
      if (p[5] !== null && (!row.lastObservationAt || Date.parse(String(p[5])) > Date.parse(row.lastObservationAt))) {
        row.lastObservationKey = String(p[4]);
        row.lastObservationAt = String(p[5]);
      }
      if (p[10] != null) row.observationHistory = JSON.parse(String(p[10]));
      row.lastEvaluatedAt = iso(t);
      row.nextEvaluateAt = t + Number(p[6]);
      row.failureCount = 0;
      row.lastErrorAt = null;
      row.leaseOwnerId = null; row.leaseToken = null; row.leaseExpiresAt = null;
      return ok([{ id: row.targetKey }]);
    }

    // Find incident id (dedup path)
    if (text.includes('SELECT "id" FROM "alert_incidents"')) {
      const fp = String(p[0]);
      const inc = this.incidents.find((i) => i.fingerprint === fp && (i.state === "ACTIVE" || i.state === "ACKNOWLEDGED"));
      return inc ? ok([{ id: inc.id }]) : ok([]);
    }

    // Incident update (occurrence++)
    if (text.includes('UPDATE "alert_incidents"') && text.includes('"occurrenceCount"')) {
      const fp = String(p[0]);
      const inc = this.incidents.find((i) => i.fingerprint === fp && (i.state === "ACTIVE" || i.state === "ACKNOWLEDGED"));
      if (!inc) return ok([]);
      inc.occurrenceCount = Math.min(inc.occurrenceCount + 1, 2147483647);
      inc.latestValue = p[1] === null ? null : Number(p[1]);
      inc.latestUnit = p[2] === null ? null : String(p[2]);
      return ok([{ id: inc.id }]);
    }

    // Incident insert
    if (text.includes('INSERT INTO "alert_incidents"')) {
      const fp = String(p[1]);
      const clash = this.incidents.some((i) => i.fingerprint === fp && (i.state === "ACTIVE" || i.state === "ACKNOWLEDGED"));
      if (clash) { const e = new Error("duplicate") as Error & { code: string }; e.code = "23505"; throw e; }
      this.incidentSeq += 1;
      const id = randomUUID();
      this.incidents.push({ id, ruleId: String(p[0]), fingerprint: fp, scope: String(p[2]),
        state: "ACTIVE", occurrenceCount: 1, latestValue: p[9] === null ? null : Number(p[9]),
        latestUnit: p[10] === null ? null : String(p[10]), resolvedAt: null, resolutionReason: null });
      return ok([{ id }]);
    }

    // Incident resolve
    if (text.includes('UPDATE "alert_incidents"') && text.includes("RESOLVED")) {
      const fp = String(p[0]);
      const inc = this.incidents.find((i) => i.fingerprint === fp && (i.state === "ACTIVE" || i.state === "ACKNOWLEDGED"));
      if (!inc) return ok([]);
      inc.state = "RESOLVED";
      inc.resolvedAt = iso(t);
      inc.resolutionReason = p[1] === null ? null : String(p[1]);
      return ok([{ id: inc.id }]);
    }

    // Event insert
    if (text.includes('INSERT INTO "alert_events"')) {
      this.eventSeq += 1;
      const literal = text.match(/'(OPENED|RESOLVED|ACKNOWLEDGED|UPDATED)'/);
      const type = literal ? literal[1]! : String(p[1]);
      this.events.push({ id: randomUUID(), incidentId: String(p[0]), type, metadata: p[1] ?? null });
      return ok([{ id: "event" }]);
    }

    throw new Error(`FakeDb: unhandled SQL: ${text.slice(0, 80)}`);
  }
}

export function makeEval(overrides: Partial<EvalRow> & { targetKey: string; ruleId: string }): EvalRow {
  return {
    scope: "PLATFORM", workspaceId: null, projectId: null, deploymentId: null,
    runtimeInstanceId: null, runtimeGeneration: null, lastObservationKey: null, lastObservationAt: null,
    breachStreak: 0, recoveryStreak: 0, consecutiveObservations: 0, lastEvaluatedAt: null,
    nextEvaluateAt: now() - 1_000, leaseOwnerId: null, leaseToken: null, leaseExpiresAt: null,
    fencingToken: 0n, failureCount: 0, lastErrorAt: null, ...overrides,
  };
}

export function makeRule(overrides: Partial<RuleRow> & { id: string }): RuleRow {
  return {
    name: "rule", scope: "PLATFORM", workspaceId: null, projectId: null, category: "CPU_HIGH",
    unit: "percentage", severity: "WARNING", comparison: "GT", threshold: 80, thresholdUnit: "percentage",
    recoveryThreshold: 70, windowSeconds: 60, requiredObservations: 3, recoveryObservations: 3,
    enabled: true, ...overrides,
  };
}
