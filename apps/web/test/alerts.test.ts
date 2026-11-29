import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { ApiError, apiFetch } from "../lib/api";
import {
  alertError, alertKey, alertPath, alertPollInterval, canAcknowledge, categoryLabel,
  comparisonLabel, dateFilter, formatAlertDate, formatAlertValue, isResolvedConflict,
  parseAcknowledgement, parseIncident, parseOverview, parsePage, parseRule, postAcknowledgement, recentUnresolved,
  scopedAlert, severityLabel, stateLabel, unresolvedCount,
} from "../components/dashboard/alerts-model";

const date = "2026-11-29T12:34:00.000Z";
const id = "12feda2f-5c2a-45a6-8922-67bc878707bd";
const other = "13feda2f-5c2a-45a6-8922-67bc878707bd";
const source = {
  id, scope: "WORKSPACE", severity: "WARNING", state: "ACTIVE", category: "CPU_HIGH",
  projectId: null, deploymentId: null, runtimeInstanceId: null, runtimeGeneration: null,
  firstObservedAt: date, lastObservedAt: date, occurrenceCount: 3, acknowledgedAt: null, acknowledgedBy: null,
  resolvedAt: null, createdAt: date, resolutionReason: null, latestValue: 90, latestUnit: "percentage", ruleId: other, ruleName: "High CPU rule",
};
const overview = {
  window: "all_time",
  counts: { active: 2, acknowledged: 3, resolved: 6, unresolvedCritical: 1, unresolvedWarning: 3, unresolvedInfo: 1 },
};

test("overview requires returned counts and accepts explicit zero", () => {
  assert.deepEqual(parseOverview(overview), overview);
  assert.throws(() => parseOverview({ window: "all_time", counts: {} }), /unexpected response/);
  assert.throws(() => parseOverview({ ...overview, counts: { ...overview.counts, resolved: "6" } }), /unexpected response/);
  assert.equal(parseOverview({ ...overview, counts: { ...overview.counts, active: 0 } }).counts.active, 0);
});

test("incident parser selects public fields and checks scope, ID, dates and units", () => {
  const item = parseIncident({ ...source, metadata: { private: true }, fingerprint: "secret" });
  assert.deepEqual(item, source);
  assert.throws(() => scopedAlert(item, "platform"), /unexpected response/);
  assert.throws(() => scopedAlert(item, "workspace", other), /unexpected response/);
  assert.throws(() => parseIncident({ ...source, createdAt: "2026-12-40T12:34:00.000Z" }), /unexpected response/);
  assert.throws(() => parseIncident({ ...source, latestValue: Infinity }), /unexpected response/);
  assert.throws(() => parseIncident({ ...source, latestUnit: "unknown" }), /unexpected response/);
});

test("pagination preserves opaque cursors and bounds payload records", () => {
  const cursor = "eyJhdCI6IjIwMjYtMTEtMjkifQ_A-";
  const result = parsePage({ items: [source], nextCursor: cursor }, parseIncident, 1);
  assert.equal(result.nextCursor, cursor);
  assert.equal(new URLSearchParams(alertPath("workspace", "/incidents", { state: "ACTIVE" }, 25, result.nextCursor).split("?")[1]).get("cursor"), cursor);
  assert.throws(() => parsePage({ items: [source, source], nextCursor: null }, parseIncident, 1), /unexpected response/);
  assert.throws(() => parsePage({ items: [], nextCursor: "../unsafe" }, parseIncident, 1), /unexpected response/);
  assert.equal(alertPath("platform", "/overview", { projectId: id, deploymentId: other, severity: "WARNING" }), "/alerts/platform/overview?severity=WARNING");
});

test("TanStack alert cache keys isolate users, workspaces, scope, filters, cursors and detail IDs", () => {
  const client = new QueryClient();
  const key = alertKey("user-a", "workspace-a", "workspace", "incidents", { state: "ACTIVE" }, null, 25);
  client.setQueryData(key, [source]);
  const variant = (user: string, workspace: string, scope: "workspace" | "platform", state: string, cursor: string | null) =>
    alertKey(user, workspace, scope, "incidents", { state }, cursor, 25);
  for (const different of [
    variant("user-b", "workspace-a", "workspace", "ACTIVE", null),
    variant("user-a", "workspace-b", "workspace", "ACTIVE", null),
    variant("user-a", "workspace-a", "platform", "ACTIVE", null),
    variant("user-a", "workspace-a", "workspace", "RESOLVED", null),
    variant("user-a", "workspace-a", "workspace", "ACTIVE", "cursor"),
  ]) assert.equal(client.getQueryData(different), undefined);
  client.setQueryData(alertKey("user-a", "workspace-a", "workspace", "incident", id), source);
  assert.equal(client.getQueryData(alertKey("user-a", "workspace-a", "workspace", "incident", other)), undefined);
  client.clear();
});

test("disabled and authorization errors stop polling while unavailable and throttled calls back off", () => {
  for (const [status, code, title] of [
    [503, "ALERTS_DISABLED", "Alerts are disabled"], [401, "UNAUTHORIZED", "Session expired"],
    [403, "FORBIDDEN", "Access denied"], [404, "NOT_FOUND", "Alert resource unavailable"],
    [400, "VALIDATION_ERROR", "Invalid alert request"],
  ] as const) {
    const error = new ApiError(status, "private diagnostic", code);
    assert.equal(alertError(error).title, title);
    assert.equal(alertPollInterval(error), false);
    assert.doesNotMatch(alertError(error).description, /private diagnostic/);
  }
  for (const code of ["ALERTS_UNAVAILABLE", "DEPENDENCY_NOT_READY", "ALERTS_BUSY"]) {
    assert.equal(alertPollInterval(new ApiError(503, "", code), 1), 90_000);
    assert.equal(alertPollInterval(new ApiError(503, "", code), 2), 180_000);
  }
  assert.equal(alertPollInterval(new ApiError(429, "")), 120_000);
  assert.equal(alertPollInterval(new TypeError("Fetch failed")), 90_000);
  assert.equal(alertPollInterval(null), 45_000);
});

test("permission and acknowledgement models preserve actor and distinguish a resolved conflict", () => {
  assert.equal(canAcknowledge("workspace", "OWNER"), true);
  assert.equal(canAcknowledge("workspace", "ADMIN"), true);
  assert.equal(canAcknowledge("workspace", "MEMBER"), false);
  assert.equal(canAcknowledge("platform", "OWNER"), false);
  assert.equal(canAcknowledge("platform", null, true), true);
  const data = { id, state: "ACKNOWLEDGED", acknowledgedAt: date, acknowledgedBy: other };
  assert.deepEqual(parseAcknowledgement(data), data);
  assert.throws(() => parseAcknowledgement({ ...data, state: "RESOLVED" }), /unexpected response/);
  assert.equal(isResolvedConflict(new ApiError(409, "", "ALERT_RESOLVED")), true);
  assert.equal(isResolvedConflict(new ApiError(409, "", "OTHER")), false);
});

test("bell total includes active and acknowledged incidents and excludes resolved incidents", () => {
  assert.equal(unresolvedCount(parseOverview(overview)), 5);
  const active = parseIncident(source);
  const acknowledged = parseIncident({ ...source, id: other, state: "ACKNOWLEDGED" });
  const resolved = parseIncident({ ...source, state: "RESOLVED" });
  assert.deepEqual(recentUnresolved([active, resolved, acknowledged], 1), [acknowledged]);
  assert.deepEqual(recentUnresolved([active, { ...acknowledged, id: active.id }], 5), [{ ...acknowledged, id: active.id }]);
});

test("acknowledgement sends a credentialed scoped POST and preserves an HTTP conflict", async (t) => {
  const data = { id, state: "ACKNOWLEDGED", acknowledgedAt: date, acknowledgedBy: other };
  let response = Response.json({ success: true, data });
  const fetch = t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.match(path, new RegExp("/api/v1/alerts/platform/incidents/" + id + "/acknowledge$"));
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "include");
    assert.equal(init.body, "{}");
    return response;
  });
  assert.deepEqual(await postAcknowledgement(apiFetch, "platform", id), data);
  response = Response.json({ error: { code: "ALERT_RESOLVED", message: "Already resolved" } }, { status: 409 });
  await assert.rejects(postAcknowledgement(apiFetch, "platform", id), isResolvedConflict);
  assert.equal(fetch.mock.callCount(), 2);
});

test("severity, status, categories, dates, rule thresholds and units format explicitly", () => {
  assert.equal(severityLabel("INFO"), "Informational");
  assert.equal(stateLabel("ACKNOWLEDGED"), "Acknowledged");
  assert.equal(categoryLabel("CPU_HIGH"), "High CPU");
  assert.match(formatAlertDate(date), /Nov 29, 2026.*12:34 PM UTC/);
  assert.equal(formatAlertDate(null), "—");
  assert.equal(dateFilter("2026-11-29"), "2026-11-29T00:00:00.000Z");
  assert.equal(dateFilter("2026-02-30"), undefined);
  assert.equal(formatAlertValue(0, "bytes"), "0 B");
  assert.equal(formatAlertValue(0.9, "ratio"), "0.9");
  const rule = parseRule({
    id, name: "CPU", description: null, scope: "WORKSPACE", projectId: other, category: "CPU_HIGH",
    severity: "CRITICAL", unit: "percentage", threshold: 80, comparison: "GTE", thresholdUnit: "percentage",
    recoveryThreshold: 70, windowSeconds: 30, requiredObservations: 3, recoveryObservations: 2, enabled: true, createdAt: date,
  });
  assert.equal(comparisonLabel(rule.comparison) + " " + formatAlertValue(rule.threshold, rule.thresholdUnit), "≥ 80%");
  assert.equal(formatAlertValue(rule.windowSeconds, "seconds"), "30 s");
});
