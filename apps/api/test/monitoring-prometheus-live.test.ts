import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import test from "node:test";
import { queryCatalog } from "../src/monitoring/catalog.js";
import { loadMonitoringConfig } from "../src/monitoring/config.js";
import { PrometheusClient } from "../src/monitoring/prometheus-client.js";

const exec = promisify(execFile);
const docker = async (...args: string[]) => (await exec("docker", args, { timeout: 20_000 })).stdout.trim();

test("disposable Prometheus serves real catalog instant and range queries with freshness gates", {
  skip: process.env.CLOUDPILOT_PHASE_E_DOCKER !== "1",
  timeout: 50_000,
}, async (t) => {
  const start = 1_700_000_000;
  const api = 'job="cloudpilot-api",instance="fixture"';
  const worker = 'job="cloudpilot-worker",instance="fixture"';
  const pg = 'job="cloudpilot-postgres",instance="fixture"';
  const metrics: string[] = [];
  const emit = (name: string, labels: string, values: (number | string)[]) => {
    for (const [i, value] of values.entries()) metrics.push(`${name}{${labels}} ${value} ${start + i * 15}`);
  };
  const steady = (value: number) => Array(8).fill(value);
  emit("up", api, steady(1));
  emit("up", worker, steady(1));
  emit("up", pg, steady(1));
  emit("cloudpilot_http_requests_in_flight", api, steady("NaN"));
  emit("cloudpilot_http_requests_total", `${api},route="/busy",status="200"`, steady(0).map((_, i) => 3 * i));
  emit("cloudpilot_http_requests_total", `${api},route="/busy",status="500"`, steady(0).map((_, i) => i));
  emit("cloudpilot_http_requests_total", `${api},route="/idle",status="200"`, steady(10));
  emit("cloudpilot_queue_jobs", `${api},queue="runtime",state="waiting-children"`, steady(0));
  emit("cloudpilot_queue_collection_success", api, [1, 1, 1, 1, 1, 0, 1, 1]);
  emit("cloudpilot_queue_last_success_timestamp_seconds", `${api},source="bullmq"`, steady(start + 30));
  emit("cloudpilot_infra_backend_up", pg, [1, 1, 1, 1, 1, 0, 1, 1]);
  emit("cloudpilot_infra_last_success_timestamp_seconds", `${pg},backend="postgres"`, steady(start + 30));
  emit("cloudpilot_postgres_connections", `${pg},backend="postgres"`, steady(7));
  emit("cloudpilot_worker_available", worker, steady(1));
  emit("cloudpilot_worker_health_monitoring_enabled", worker, steady(1));
  emit("cloudpilot_worker_automatic_recovery_enabled", worker, steady(0));

  for (let i = 0; i < 101; i++) {
    metrics.push(`cloudpilot_worker_job_stalls_total{job="cloudpilot-worker",instance="fixture-${i}",queue="runtime"} 1 ${start+60}`);
  }

  const name = `cloudpilot-e-prom-${randomUUID()}`;
  t.after(async () => { await docker("rm", "-f", name).catch(() => undefined); });
  const shell = `set -eu
cat >/tmp/source.om <<'EOF'
${metrics.join("\n")}
# EOF
EOF
printf 'scrape_configs: []\\n' >/tmp/prometheus.yml
/bin/promtool tsdb create-blocks-from openmetrics /tmp/source.om /tmp/fixture >/tmp/import.log
exec /bin/prometheus --config.file=/tmp/prometheus.yml --storage.tsdb.path=/tmp/fixture --web.listen-address=0.0.0.0:9090`;
  await docker("run", "--detach", "--rm", "--pull=never", "--name", name, "--publish", "127.0.0.1::9090",
    "--entrypoint", "/bin/sh", "prom/prometheus:v3.13.5", "-c", shell);
  const address = await docker("port", name, "9090/tcp");
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const baseUrl = `http://${address}`;
  let ready = false;
  for (let i = 0; i < 25 && !ready; i++) {
    try { ready = (await fetch(`${baseUrl}/-/ready`, { signal: AbortSignal.timeout(400) })).ok; } catch {}
    if (!ready) await delay(200);
  }
  assert.ok(ready, "disposable Prometheus did not become ready");

  const client = new PrometheusClient(loadMonitoringConfig({
    MONITORING_API_ENABLED: "true", PROMETHEUS_BASE_URL: baseUrl, PROMETHEUS_QUERY_TIMEOUT_MS: "1000",
  }));
  const instant = (id: string, elapsed = 60) => client.query({ id, timeMs: (start + elapsed) * 1000 });
  const at = (elapsed: number) => (start + elapsed) * 1000;
  for (const entry of queryCatalog) {
    const result = await instant(entry.id);
    if (entry.id === "worker.stalls") {
      assert.equal(result.status, "invalid_upstream");
      assert.deepEqual(result.series, []);
      continue;
    }
    assert.ok(result.status === "ok" || result.status === "empty", `${entry.id}: ${result.message}`);
  }
  assert.equal((await instant("app.error_rate")).series[0]?.points[0]?.value, 0.25);
  const idle = await client.query({ id: "app.request_rate", timeMs: at(60), filters: { route: "/idle" } });
  assert.equal(idle.series[0]?.points[0]?.value, 0);
  assert.equal((await instant("app.in_flight")).series[0]?.points[0]?.value, null);
  assert.equal((await instant("recovery.attempts_total")).status, "empty");
  assert.equal((await instant("platform.worker_available")).series[0]?.points[0]?.value, 1);
  assert.equal((await instant("platform.health_monitoring_enabled")).series[0]?.points[0]?.value, 1);
  assert.equal((await instant("platform.automatic_recovery_enabled")).series[0]?.points[0]?.value, 0);

  for (const [id, value] of [["queue.jobs", 0], ["infra.postgres_connections", 7]] as const) {
    assert.equal((await instant(id, 75)).status, "empty", "a failed collection must suppress retained values");
    assert.equal((await instant(id, 90)).status, "empty", "an expired collection must suppress retained values");
    const range = await client.query({ id, startMs: at(60), endMs: at(90), stepSeconds: 15 });
    assert.equal(range.status, "ok");
    assert.deepEqual(range.series[0]?.points, [{ timestampMs: at(60), value }]);
  }
});
