import { createServer } from "node:http";
import { PLATFORM_GROUPS, DEPLOYMENT_CURRENT, DEPLOYMENT_HISTORY } from "../components/dashboard/monitoring-model";

const project = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const deployment = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const secondDeployment = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const workspace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const server = createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url ?? "/", "http://127.0.0.1");
  const path = pathname.replace(/^\/api\/v1/, "");
  const session = /(?:^|; )cloudpilot_session=([a-z]+)/.exec(request.headers.cookie ?? "")?.[1] ?? "member";
  response.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:13196");
  response.setHeader("Access-Control-Allow-Credentials", "true");
  response.setHeader("Content-Type", "application/json");
  const send = (data: unknown) => response.end(JSON.stringify({ success: true, data }));
  const deny = (status: number, code: string) => {
    response.statusCode = status;
    response.end(JSON.stringify({ success: false, error: { code, message: "Fixture response" } }));
  };
  if (session === "expired" && path !== "/auth/me" && path !== "/workspaces") return deny(401, "UNAUTHORIZED");
  if (path === "/auth/me") return send({ id: session, email: "fixture@example.test", name: "Fixture User", imageUrl: null, providers: [] });
  if (path === "/workspaces") return send({ activeWorkspaceId: workspace, workspaces: [{ id: workspace, name: "Fixture workspace", slug: "fixture", role: "OWNER" }] });
  if (path === "/projects") return send([{ id: project, name: "Fixture project" }]);
  if (path === `/projects/${project}/deployments`) return send({ items: [
    { id: deployment, status: "RUNNING", createdAt: "2026-11-28T08:00:00.000Z" },
    { id: secondDeployment, status: "STOPPED", createdAt: "2026-11-27T08:00:00.000Z" },
  ] });
  if (session === "disabled") return deny(503, "MONITORING_DISABLED");
  const now = Date.now();
  const requested = searchParams.get("metric");
  if (path.startsWith("/monitoring/platform/")) {
    if (session !== "operator") return deny(403, "FORBIDDEN");
    const group = PLATFORM_GROUPS.find((item) => path.endsWith("/" + item.id));
    if (!group) return deny(404, "NOT_FOUND");
    const range = searchParams.has("startMs");
    const step = Number(searchParams.get("stepSeconds")) * 1000;
    return send({ group: group.id, metrics: group.metrics.filter(({ id }) => !requested || requested === id).map(({ id, unit }) => {
      const value = id === "platform.automatic_recovery_enabled" || id === "app.request_rate" ? 0 : unit === "ratio" ? 0.25 : 1;
      const stale = id === "queue.jobs";
      return { id, unit, availability: stale ? "stale" : "available", evaluationTimeMs: now, freshness: null,
        series: stale ? [] : [{ labels: { job: "cloudpilot-api", instance: "private-fixture" }, points: range
          ? [value, null, value, value].map((v, i) => ({ evaluationTimestampMs: now - step * (4 - i), value: v }))
          : [{ evaluationTimestampMs: now, value }] }] };
    }) });
  }
  if (path.includes("/monitoring/overview")) return send({ availability: "available", latestObservationMs: now, freshnessMs: 10000,
    metrics: { current: DEPLOYMENT_CURRENT, history: DEPLOYMENT_HISTORY },
    history: { enabled: true, maxRangeMs: 1_200_000, cadenceSeconds: 10, maxRecords: 120, durable: false } });
  if (path.includes("/monitoring/current")) {
    const unit = DEPLOYMENT_CURRENT.find(({ id }) => id === requested)?.unit;
    return send({ status: requested?.endsWith("limit_bytes") ? "empty" : "available", metric: requested, unit,
      segments: requested?.endsWith("limit_bytes") ? [] : [{points: [{timestampMs: now, value: 0}]}] });
  }
  if (path.includes("/monitoring/history")) {
    const unit = DEPLOYMENT_HISTORY.find(({ id }) => id === requested)?.unit;
    return send({ status: "available", metric: requested, unit, segments: [
      { points: [{ timestampMs: now - 60_000, value: 120 }, { timestampMs: now - 50_000, value: null }] },
      { points: [{ timestampMs: now - 30_000, value: 150 }, { timestampMs: now - 20_000, value: 180 }] },
    ] });
  }
  deny(404, "NOT_FOUND");
});
server.listen(18196, "127.0.0.1");
