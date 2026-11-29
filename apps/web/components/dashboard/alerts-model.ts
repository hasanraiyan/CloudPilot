import { ApiError } from "@/lib/api";

export type AlertScope = "workspace" | "platform";
export const SEVERITIES = ["INFO", "WARNING", "CRITICAL"] as const;
export const STATES = ["ACTIVE", "ACKNOWLEDGED", "RESOLVED"] as const;
export const CATEGORIES = [
  "CPU_HIGH", "MEMORY_HIGH", "DEPLOYMENT_UNHEALTHY", "CONTAINER_STOPPED", "WORKER_UNAVAILABLE",
  "POSTGRESQL_UNAVAILABLE", "REDIS_UNAVAILABLE", "MONITORING_DATA_STALE", "RECOVERY_FAILED",
] as const;

export type Severity = typeof SEVERITIES[number];
export type IncidentState = typeof STATES[number];
export type Category = typeof CATEGORIES[number];
export type AlertFilters = {
  severity?: Severity;
  state?: IncidentState;
  category?: Category;
  projectId?: string;
  deploymentId?: string;
  from?: string;
  to?: string;
};

const unitLabels = {
  ratio: "", percentage: "%", count: "", seconds: "s", milliseconds: "ms", connections: "connections",
  bytes: "B", operations_per_second: "ops/s", requests_per_second: "req/s",
} as const;
export type Unit = keyof typeof unitLabels;
type Scope = "WORKSPACE" | "PLATFORM";

export const OVERVIEW_KEYS = [
  "active", "acknowledged", "resolved", "unresolvedCritical", "unresolvedWarning", "unresolvedInfo",
] as const;
export type Overview = { window: "all_time" | "filtered"; counts: Record<typeof OVERVIEW_KEYS[number], number> };
export type Page<T> = { items: T[]; nextCursor: string | null };

export type Incident = {
  id: string; scope: Scope; severity: Severity; state: IncidentState;
  projectId: string | null; deploymentId: string | null;
  runtimeInstanceId: string | null; runtimeGeneration: number | null;
  firstObservedAt: string; lastObservedAt: string; occurrenceCount: number;
  acknowledgedAt: string | null; acknowledgedBy: string | null;
  resolvedAt: string | null; createdAt: string; resolutionReason: "recovered" | null;
  latestValue: number | null; latestUnit: Unit | null;
  category: Category; ruleId: string; ruleName: string;
};
export type IncidentEvent = { id: string; type: "OPENED" | "ACKNOWLEDGED" | "RESOLVED" | "UPDATED"; actorId: string | null; createdAt: string };
export type Rule = {
  id: string; name: string; description: string | null; category: Category; scope: Scope;
  severity: Severity; projectId: string | null; unit: Unit; threshold: number | null;
  comparison: "GT" | "GTE" | "LT" | "LTE" | null; thresholdUnit: Unit | null;
  recoveryThreshold: number | null; windowSeconds: number; requiredObservations: number;
  recoveryObservations: number; enabled: boolean; createdAt: string;
};
export type Acknowledgement = { id: string; state: "ACKNOWLEDGED"; acknowledgedAt: string; acknowledgedBy: string | null };

type Check = (value: unknown) => boolean;
type Fields<T> = { [K in keyof T]: Check };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === "string";
const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const member = (values: readonly string[]): Check => (value) => string(value) && values.includes(value);
const nullable = (check: Check): Check => (value) => value === null || check(value);
export const isAlertId = (value: unknown): value is string => string(value) && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const timestamp = (value: unknown) => string(value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const scope = member(["WORKSPACE", "PLATFORM"]);
const unit = member(Object.keys(unitLabels));

function invalidResponse(): never {
  throw new ApiError(502, "The alerts service returned an unexpected response.", "INVALID_ALERT_RESPONSE");
}

function parseFields<T extends object>(fields: Fields<T>) {
  return (input: unknown): T => {
    if (!record(input)) return invalidResponse();
    const entries = Object.entries<Check>(fields);
    if (!entries.every(([key, check]) => check(input[key]))) return invalidResponse();
    return Object.fromEntries(entries.map(([key]) => [key, input[key]])) as T;
  };
}

const parseCounts = parseFields<Overview["counts"]>({
  active: count, acknowledged: count, resolved: count, unresolvedCritical: count, unresolvedWarning: count, unresolvedInfo: count,
});
export function parseOverview(input: unknown): Overview {
  if (!record(input) || (input.window !== "all_time" && input.window !== "filtered")) return invalidResponse();
  return { window: input.window, counts: parseCounts(input.counts) };
}

export const parseIncident = parseFields<Incident>({
  id: isAlertId, scope, severity: member(SEVERITIES), state: member(STATES),
  projectId: nullable(isAlertId), deploymentId: nullable(isAlertId), runtimeInstanceId: nullable(isAlertId),
  runtimeGeneration: nullable(count), firstObservedAt: timestamp, lastObservedAt: timestamp, occurrenceCount: count,
  acknowledgedAt: nullable(timestamp), acknowledgedBy: nullable(isAlertId), resolvedAt: nullable(timestamp), createdAt: timestamp,
  resolutionReason: nullable(member(["recovered"])), latestValue: nullable(numeric), latestUnit: nullable(unit),
  category: member(CATEGORIES), ruleId: isAlertId, ruleName: string,
});
export const parseIncidentEvent = parseFields<IncidentEvent>({
  id: isAlertId, type: member(["OPENED", "ACKNOWLEDGED", "RESOLVED", "UPDATED"]), actorId: nullable(isAlertId), createdAt: timestamp,
});
export const parseRule = parseFields<Rule>({
  id: isAlertId, name: string, description: nullable(string), category: member(CATEGORIES), scope, severity: member(SEVERITIES),
  projectId: nullable(isAlertId), unit, threshold: nullable(numeric), comparison: nullable(member(["GT", "GTE", "LT", "LTE"])),
  thresholdUnit: nullable(unit), recoveryThreshold: nullable(numeric), windowSeconds: count, requiredObservations: count,
  recoveryObservations: count, enabled: (value) => typeof value === "boolean", createdAt: timestamp,
});
export const parseAcknowledgement = parseFields<Acknowledgement>({
  id: isAlertId, state: member(["ACKNOWLEDGED"]), acknowledgedAt: timestamp, acknowledgedBy: nullable(isAlertId),
});

export function parsePage<T>(input: unknown, parse: (value: unknown) => T, limit: number): Page<T> {
  if (!record(input) || !Array.isArray(input.items) || input.items.length > limit ||
      !(input.nextCursor === null || (string(input.nextCursor) && /^[A-Za-z0-9_-]{1,160}$/.test(input.nextCursor)))) {
    return invalidResponse();
  }
  return { items: input.items.map(parse), nextCursor: input.nextCursor };
}

export function scopedAlert<T extends { scope: Scope; id: string }>(item: T, target: AlertScope, id?: string) {
  if (item.scope !== (target === "workspace" ? "WORKSPACE" : "PLATFORM") || (id && item.id !== id.toLowerCase())) {
    return invalidResponse();
  }
  return item;
}

export function alertPath(scope: AlertScope, endpoint: string, filters: AlertFilters = {}, limit?: number, cursor?: string | null) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value && (scope === "workspace" || (key !== "projectId" && key !== "deploymentId"))) params.set(key, value);
  }
  if (limit !== undefined) params.set("limit", String(limit));
  if (cursor) params.set("cursor", cursor);
  return "/alerts" + (scope === "platform" ? "/platform" : "") + endpoint + (params.size ? "?" + params : "");
}

export async function postAcknowledgement(
  read: (path: string, init: RequestInit) => Promise<unknown>, scope: AlertScope, id: string | null,
) {
  if (!isAlertId(id)) throw new Error("Invalid incident identifier");
  const path = alertPath(scope, "/incidents/" + encodeURIComponent(id) + "/acknowledge");
  const result = parseAcknowledgement(await read(path, { method: "POST", body: "{}" }));
  return result.id === id.toLowerCase() ? result : invalidResponse();
}

export function alertKey(userId: string, workspaceId: string, scope: AlertScope, resource?: string, ...parameters: unknown[]) {
  const prefix = ["alerts", userId, workspaceId, scope] as const;
  return resource ? [...prefix, resource, ...parameters] as const : prefix;
}

export function isResolvedConflict(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.code === "ALERT_RESOLVED";
}

export function alertPollInterval(error: unknown, failures = 0): number | false {
  if (!error) return 45_000;
  if (error instanceof ApiError && error.code === "ALERTS_DISABLED") return false;
  if (error instanceof ApiError && error.status < 500 && error.status !== 429) return false;
  return failures > 1 ? 180_000 : error instanceof ApiError && error.status === 429 ? 120_000 : 90_000;
}

export function alertError(error: unknown): { title: string; description: string } {
  if (error instanceof ApiError) {
    if (error.code === "ALERTS_DISABLED") return { title: "Alerts are disabled", description: "CloudPilot alerting is disabled for this deployment." };
    if (error.status === 401) return { title: "Session expired", description: "Sign in again to view alerts." };
    if (error.code === "CSRF_INVALID") return { title: "Request verification failed", description: "Refresh the page and try again." };
    if (error.status === 403) return { title: "Access denied", description: "Your account lacks permission for this alert scope or action." };
    if (error.status === 404) return { title: "Alert resource unavailable", description: "The resource is missing or inaccessible in this scope." };
    if (error.status === 400) return { title: "Invalid alert request", description: "Check the filters or return to the first page." };
    if (isResolvedConflict(error)) return { title: "Incident resolved", description: "This incident resolved before it could be acknowledged." };
    if (error.status === 429 || error.code === "ALERTS_BUSY") return { title: "Alerts are busy", description: "Wait a moment before trying again." };
  }
  return { title: "Alerts unavailable", description: "CloudPilot could not load current alert data. Try again shortly." };
}

export function canAcknowledge(scope: AlertScope, role?: string | null, platformAuthorized = false) {
  return scope === "platform" ? platformAuthorized : role === "OWNER" || role === "ADMIN";
}

export const unresolvedCount = (overview: Overview) => overview.counts.active + overview.counts.acknowledged;

export function recentUnresolved(incidents: Incident[], limit: number) {
  const distinct = new Map(incidents.filter(({ state }) => state !== "RESOLVED").map((incident) => [incident.id, incident]));
  return [...distinct.values()].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).slice(0, limit);
}

export function severityLabel(severity: Severity) {
  return { INFO: "Informational", WARNING: "Warning", CRITICAL: "Critical" }[severity];
}
export function stateLabel(state: IncidentState) {
  return { ACTIVE: "Active", ACKNOWLEDGED: "Acknowledged", RESOLVED: "Resolved" }[state];
}
export function categoryLabel(category: Category) {
  return {
    CPU_HIGH: "High CPU", MEMORY_HIGH: "High memory", DEPLOYMENT_UNHEALTHY: "Unhealthy deployment",
    CONTAINER_STOPPED: "Container stopped", WORKER_UNAVAILABLE: "Worker unavailable", POSTGRESQL_UNAVAILABLE: "PostgreSQL unavailable",
    REDIS_UNAVAILABLE: "Redis unavailable", MONITORING_DATA_STALE: "Monitoring data stale", RECOVERY_FAILED: "Recovery failed",
  }[category];
}

export function comparisonLabel(value: Rule["comparison"]) {
  return value ? { GT: ">", GTE: "≥", LT: "<", LTE: "≤" }[value] : "—";
}

const utcDate = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const numberFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 4 });
export function formatAlertDate(value: string | null) {
  if (!value || !timestamp(value)) return "—";
  return utcDate.format(Date.parse(value)) + " UTC";
}
export function formatAlertValue(value: number | null, unit: Unit | null) {
  if (value === null || !Number.isFinite(value)) return "—";
  const suffix = unit ? unitLabels[unit] : "";
  return numberFormat.format(value) + (suffix && suffix !== "%" ? " " : "") + suffix;
}
export function dateFilter(date: string) {
  const value = date + "T00:00:00.000Z";
  return timestamp(value) ? value : undefined;
}
