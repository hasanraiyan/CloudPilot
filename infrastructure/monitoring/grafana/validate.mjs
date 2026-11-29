import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.env.CLOUDPILOT_RUN_GRAFANA_VALIDATION, "1");
const monitor = "infrastructure/monitoring";
const path = join(monitor, "grafana/dashboards");
const dashboards = readdirSync(path).filter((file) => file.endsWith(".json")).map((file) =>
  JSON.parse(readFileSync(join(path, file), "utf8")));
assert.equal(dashboards.length, 7);
assert.equal(new Set(dashboards.map(({ uid }) => uid)).size, 7);
const run = "cp594-" + randomUUID();
const temp = mkdtempSync(join(tmpdir(), run + "-"));
const secretFile = join(temp, "grafana.password");
const password = randomBytes(32).toString("base64url");
async function unusedPort() {
  const probe = createServer();
  await new Promise((done, fail) => probe.once("error", fail).listen(0, "127.0.0.1", done));
  const address = probe.address();
  await new Promise((done) => probe.close(done));
  assert.ok(address && typeof address !== "string");
  return address.port;
}
const grafanaPort = await unusedPort();
const prometheusPort = await unusedPort();
assert.notEqual(grafanaPort, prometheusPort);
const grafana = `http://127.0.0.1:${grafanaPort}`;
const auth = { Authorization: "Basic " + Buffer.from("cloudpilot-admin:" + password).toString("base64") };
const uid = "cloudpilot-prometheus";
const env = { ...process.env, CLOUDPILOT_GRAFANA_PASSWORD_FILE: secretFile,
  CLOUDPILOT_GRAFANA_PORT: String(grafanaPort), CLOUDPILOT_PROMETHEUS_PORT: String(prometheusPort),
  CLOUDPILOT_METRICS_TOKEN_FILE: secretFile, CLOUDPILOT_INFRA_TOKEN_FILE: secretFile };
const base = ["-p", run, "-f", monitor + "/docker-compose.yml", "-f", monitor + "/docker-compose.grafana.yml"];
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", env, timeout: 300_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
const compose = (...args) => docker("compose", ...base, ...args);
let started = false;
async function get(url, options) {
  return fetch(url, { signal: AbortSignal.timeout(5000), ...options });
}
async function json(url, options) {
  const response = await get(url, options);
  if (!response.ok) throw Error(`Unexpected HTTP ${response.status} for ${new URL(url).pathname}`);
  return response.json();
}
async function wait(label, run) {
  for (let i = 0; i < 80; i++) {
    try { const value = await run(); if (value) return value; } catch {}
    await delay(500);
  }
  throw Error(`Timed out waiting for ${label}`);
}
function expression(value) {
  return value.replaceAll("$__rate_interval", "1m").replaceAll("$__range", "1h").replace(/\$\{\w+:regex\}/g, ".*");
}
try {
  for (const port of [grafanaPort, prometheusPort]) {
    const probe = createServer();
    await new Promise((done, fail) => probe.once("error", fail).listen(port, "127.0.0.1", done));
    await new Promise((done) => probe.close(done));
  }
  writeFileSync(secretFile, password, { mode: 0o600 });
  if (process.platform === "win32") {
    const identity = execFileSync("whoami", { encoding: "utf8" }).trim();
    execFileSync("icacls", [secretFile, "/inheritance:r", "/grant:r", `${identity}:(R,W)`], { stdio: "pipe" });
  }
  compose("config", "--quiet");
  compose("-f", monitor + "/docker-compose.metrics.yml", "-f", monitor + "/docker-compose.infrastructure.yml", "config", "--quiet");
  console.log("Base + Grafana and all-overlay Compose validation passed");
started = true;
  const upStartedAt = Date.now();
  console.error(`[${new Date().toISOString()}] compose up --wait starting (wait-timeout 240s; grafana health start_period 120s)`);
  try { const output = compose("up", "-d", "--pull", "never", "--wait", "--wait-timeout", "240"); if (output) console.error(output); }
  catch (error) {
    if (typeof error.stderr === "string") console.error(error.stderr.replaceAll(password, "[redacted]"));
    console.error(compose("ps", "-a"));
    throw Error("Isolated Compose startup failed");
  }
  console.error(`[${new Date().toISOString()}] compose up healthy after ${((Date.now() - upStartedAt) / 1000).toFixed(1)}s`);
  const health = await json(grafana + "/api/health");
  assert.equal(health.database, "ok");
  assert.equal(health.version, "13.3.2");
  console.log(JSON.stringify({ run, grafanaPort, prometheusPort, health }));
  assert.equal((await get(grafana + "/api/search")).status, 401);
  assert.equal((await get(grafana + "/api/search", { headers: { Authorization: "Basic Y2xvdWRwaWxvdC1hZG1pbjp3cm9uZw==" } })).status, 401);
  const settings = await json(grafana + "/api/frontend/settings", { headers: auth });
  assert.equal(typeof settings.featureToggles, "object");
  const policy = await json(grafana + "/api/admin/settings", { headers: auth });
  assert.equal(policy["auth.anonymous"].enabled, "false");
  assert.equal(policy.users.allow_sign_up, "false");
  assert.equal(policy.snapshots.enabled, "false");
  assert.equal(policy.snapshots.external_enabled, "false");
  assert.equal(policy.public_dashboards.enabled, "false");
  const source = await json(grafana + "/api/datasources/uid/" + uid, { headers: auth });
  assert.equal(source.url, "http://prometheus:9090");
  assert.equal(source.access, "proxy");
  const sourceHealth = await wait("Grafana Prometheus data source", async () => {
    const result = await json(grafana + "/api/datasources/uid/" + uid + "/health", { headers: auth });
    return result.status === "OK" && result;
  });
  console.log(JSON.stringify({ datasourceHealth: sourceHealth.status, source: source.url, anonymousStatus: 401,
    publicDashboards: policy.public_dashboards.enabled === "true" }));
  const search = await json(grafana + "/api/search?type=dash-db", { headers: auth });
  assert.deepEqual(search.map((item) => item.uid).sort(), dashboards.map((item) => item.uid).sort());
  let queries = 0;
  let empty = 0;
  let maxLatency = 0;
  const to = Date.now(), from = to - 3600_000;
  for (const expected of dashboards) {
    const live = await json(grafana + "/api/dashboards/uid/" + expected.uid, { headers: auth });
    assert.equal(live.meta.provisioned, true);
    assert.equal(live.dashboard.links.length, 6);
    for (const link of live.dashboard.links) {
      const destination = link.url.split("/").at(-1);
      assert.ok(search.some((item) => item.uid === destination));
    }
    assert.equal((await get(grafana + live.meta.url, { headers: auth })).status, 200);
    for (const panel of live.dashboard.panels.filter((item) => item.type !== "row")) {
      assert.equal(panel.datasource.uid, uid);
      const interpolated = panel.targets.map((target) => ({ ...target, expr: expression(target.expr), intervalMs: 15000,
        maxDataPoints: 240, exemplar: false }));
      const startedAt = performance.now();
      const response = await json(grafana + "/api/ds/query", { method: "POST", headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ from: String(from), to: String(to), queries: interpolated }) });
      maxLatency = Math.max(maxLatency, performance.now() - startedAt);
      for (const target of interpolated) {
        assert.ok(response.results[target.refId], panel.title);
        assert.equal(response.results[target.refId].error, undefined, panel.title);
        const route = target.range ? "query_range" : "query";
        const parameters = target.range ? `&start=${Math.floor(from / 1000)}&end=${Math.floor(to / 1000)}&step=30` : "";
        const result = await json(`http://127.0.0.1:9090/api/v1/${route}?query=${encodeURIComponent(target.expr)}${parameters}`);
        assert.equal(result.status, "success", panel.title);
        if (result.data.result.length === 0) empty++;
        queries++;
      }
    }
    console.log(JSON.stringify({ dashboard: expected.uid, panels: live.dashboard.panels.filter((panel) => panel.type !== "row").length }));
  }
  const validateUp = async () => {
    const response = await json(grafana + "/api/ds/query", { method: "POST", headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "now-5m", to: "now", queries: [
        { refId: "A", datasource: { type: "prometheus", uid }, expr: 'up{job="prometheus"}', instant: true, range: false },
      ] }) });
    assert.equal(response.results.A.error, undefined);
    return response.results.A.frames.some((frame) => frame.data.values.some((values) => values.includes(1)));
  };
  await wait("live self-scrape via Grafana", validateUp);
  const prefs = await get(grafana + "/api/user/preferences", { method: "PUT",
    headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ timezone: "utc" }) });
  assert.ok(prefs.ok);
  const container = compose("ps", "-q", "grafana");
  assert.match(container, /^[a-f0-9]{64}$/);
  const before = docker("inspect", "--format", "{{.State.StartedAt}}", container);
  compose("restart", "grafana");
  await wait("restarted Grafana", async () => (await json(grafana + "/api/health")).database === "ok");
  assert.notEqual(docker("inspect", "--format", "{{.State.StartedAt}}", container), before);
  assert.equal((await json(grafana + "/api/user/preferences", { headers: auth })).timezone, "utc");
  assert.equal((await json(grafana + "/api/search?type=dash-db", { headers: auth })).length, 7);
  await wait("restarted Grafana source", validateUp);
  const resource = docker("stats", "--no-stream", "--format", "{{.Name}} {{.CPUPerc}} {{.MemUsage}}", container, compose("ps", "-q", "prometheus"));
  const volumeUse = compose("exec", "-T", "grafana", "du", "-xsh", "/var/lib/grafana");
  const security = docker("inspect", "--format", "{{.Config.User}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Privileged}} {{json .HostConfig.CapDrop}} {{json .NetworkSettings.Ports}}", container);
  const logs = docker("logs", container);
  assert.ok(!logs.includes(password) && !logs.includes(auth.Authorization));
  const head = await json(`http://127.0.0.1:${prometheusPort}/api/v1/query?query=prometheus_tsdb_head_series`);
  const primary = await json("http://127.0.0.1:9090/api/v1/query?query=prometheus_tsdb_head_series");
  console.log(JSON.stringify({ queries, empty, maxLatencyMs: maxLatency, resource, volumeUse, security, isolatedHeadSeries: head.data.result[0]?.value[1],
    primaryHeadSeries: primary.data.result[0]?.value[1], restartPersistence: true }));
} finally {
  if (started) compose("down", "--volumes");
  assert.equal(dirname(temp), resolve(tmpdir()));
  rmSync(temp, { recursive: true, force: true });
}
