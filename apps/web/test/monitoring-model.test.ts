import assert from "node:assert/strict";
import test from "node:test";
import {
  chartSegments, DEPLOYMENT_CURRENT, DEPLOYMENT_HISTORY, deploymentPollMs, formatMetric,
  isMonitoringTerminal, maxPlatformRangeMs, monitoringKey, monitoringMessage, platformPollMs,
  monitoringTooltipTimestamp, platformStepSeconds, pollingInterval, PLATFORM_GROUPS,
} from "../components/dashboard/monitoring-model";

test("platform grants remain server-defined and only known metrics are exposed", () => {
  assert.equal(PLATFORM_GROUPS.length, 7);
  assert.equal(PLATFORM_GROUPS.flatMap(({ metrics }) => metrics).some(({ id }) => id.startsWith("infra.container")), false);
  assert.equal(DEPLOYMENT_CURRENT.some(({ id }) => id.includes("cpu")), false);
  assert.equal(DEPLOYMENT_HISTORY.find(({ id }) => id.includes("cpu"))?.unit, "percentage");
  assert.equal(DEPLOYMENT_HISTORY.some(({ id }) => id.includes("network")), false);
});

test("distinguishes real zero, absent memory limit, idle rates and percentage conventions", () => {
  assert.equal(formatMetric(0, "requests_per_second"), "0 req/s");
  assert.equal(formatMetric(null, "bytes"), "—");
  assert.equal(formatMetric(0.25, "ratio"), "25%");
  assert.equal(formatMetric(150, "percentage"), "150%");
  assert.equal(formatMetric(1024 ** 2, "bytes"), "1 MiB");
  assert.equal(formatMetric(30, "milliseconds"), "30 ms");
});

test("keeps small nonzero rates visible and converts ratios once", () => {
  assert.equal(formatMetric(0.004, "requests_per_second"), "0.004 req/s");
  assert.equal(formatMetric(0.000009, "ratio"), "0.0009%");
  assert.equal(formatMetric(0.00000002, "operations_per_second"), "2E-8 ops/s");
  assert.equal(formatMetric(150.25, "percentage"), "150.25%");
  assert.equal(formatMetric(Number.NaN, "percentage"), "—");
});

test("only chart payload timestamps can label a tooltip", () => {
  assert.equal(monitoringTooltipTimestamp({ stamp: 1795889158000, series0: 1 }), 1795889158000);
  for (const input of [undefined, { stamp: null }, { stamp: "0" }, { stamp: Infinity }, { stamp: 1e20 }, { label: "API" }]) {
    assert.equal(monitoringTooltipTimestamp(input), null);
  }
});

test("gaps preserve zero and never join backend identity segments", () => {
  const one = chartSegments([{ timestampMs: 10_000, value: 0 }, { timestampMs: 20_000, value: null },
    { timestampMs: 30_000, value: 15 }, { timestampMs: 60_000, value: 30 }], 10_000);
  assert.deepEqual(one.map((segment) => segment.map((point) => point.value)), [[0], [15], [30]]);
  const other = chartSegments([{ timestampMs: 70_000, value: 3 }], 10_000);
  assert.deepEqual([...one, ...other].map((segment) => segment.length), [1, 1, 1, 1]);
});

test("retry policy blocks forbidden, expired, disabled and inaccessible targets", () => {
  assert.equal(deploymentPollMs, 10_000);
  assert.equal(platformPollMs, 15_000);
  for (const error of [{ status: 401 }, { status: 403 }, { status: 503, code: "MONITORING_DISABLED" }]) {
    assert.equal(isMonitoringTerminal(error), true);
    assert.equal(pollingInterval(error, platformPollMs), false);
  }
  assert.equal(pollingInterval({ status: 404 }, deploymentPollMs), false);
  assert.equal(pollingInterval({ status: 504 }, deploymentPollMs), 60_000);
  assert.equal(pollingInterval(null, platformPollMs), 15_000);
  assert.equal(monitoringMessage({ status: 403 }).title, "Platform access restricted");
  assert.equal(monitoringMessage({ status: 401 }).title, "Session expired");
  assert.equal(monitoringMessage({ status: 503, code: "MONITORING_STALE" }).title, "Stale observations");
  assert.equal(monitoringMessage("empty").title, "No observations");
});

test("query keys separate account, workspace, project, deployment, metric and range", () => {
  const key = monitoringKey(["one", "workspace"], "deployment", "project", "deployment", "memory", 600_000);
  assert.notDeepEqual(key, monitoringKey(["two", "workspace"], "deployment", "project", "deployment", "memory", 600_000));
  assert.notDeepEqual(key, monitoringKey(["one", "different"], "deployment", "project", "deployment", "memory", 600_000));
  for (const [index, replacement] of [[3, "platform"], [4, "other-project"], [5, "other-deployment"],
    [6, "cpu"], [7, 300_000]] as const) {
    const changed = [...key];
    changed[index] = replacement;
    assert.notDeepEqual(key, changed);
  }
  assert.equal(platformStepSeconds(15_000), 15);
  assert.ok(Math.floor(maxPlatformRangeMs / 1000 / platformStepSeconds(maxPlatformRangeMs)) + 1 <= 10);
});
