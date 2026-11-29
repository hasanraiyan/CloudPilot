import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import test from "node:test";
import { createMetricsRegistry, createMetricsServer } from "@cloudpilot/metrics";
import { buildOwnershipLabels } from "@cloudpilot/queue";
import { dockerRead, validateInventory } from "../collectors.mjs";
import { createDockerObservationSource } from "../observations.mjs";

const exec = promisify(execFile);
async function docker(...args) {
  const { stdout } = await exec("docker", args, { timeout: 25_000 });
  return stdout.trim();
}

test("isolated collector and real Docker preserve instant observation provenance", {
  skip: process.env.CLOUDPILOT_OBSERVATION_DOCKER_TEST !== "1",
  timeout: 90_000,
}, async (t) => {
  const token = randomBytes(32).toString("base64url");
  const scrapeToken = randomBytes(32).toString("base64url");
  const image = "node:22-alpine";
  const imageId = await docker("image", "inspect", "--format", "{{.Id}}", image);
  async function start(memory) {
    const identity = {
      workspaceId: randomUUID(), projectId: randomUUID(), deploymentId: randomUUID(),
      runtimeInstanceId: randomUUID(), attempt: 1,
    };
    const name = `cloudpilot-${identity.projectId}-${identity.deploymentId}-1`;
    t.after(async () => { await docker("rm", "-f", name).catch(() => undefined); });
    const labels = Object.entries(buildOwnershipLabels(identity)).flatMap(([key, value]) => ["--label", `${key}=${value}`]);
    const containerId = await docker("run", "-d", "--pull=never", "--network", "none", "--name", name,
      ...labels, ...(memory ? ["--memory", memory] : []), image, "node", "-e", "setInterval(() => {}, 1000)");
    return { slot: 3, containerId, imageId, ...identity };
  }

  async function listener(read) {
    const server = createMetricsServer(createMetricsRegistry(false), scrapeToken, { token, read });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { Authorization: `Bearer ${token}` };
    return {
      base,
      headers,
      async read() {
        const result = await fetch(`${base}/internal/docker-observations`, { headers, signal: AbortSignal.timeout(5000) });
        assert.equal(result.status, 200);
        return result.json();
      },
    };
  }

  const a = await start("96m");
  const b = await start();
  const active = validateInventory([a]);
  let failStats = false;
  let removeAfterStats = false;
  const source = createDockerObservationSource(active, {
    read: async (id, stats, signal) => {
      if (stats && failStats) throw new Error("fixture stats failure");
      const result = await dockerRead(id, stats, signal);
      if (stats && removeAfterStats) await docker("rm", "-f", id);
      return result;
    },
  });
  const first = await listener(source);
  assert.equal((await fetch(`${first.base}/internal/docker-observations`)).status, 401);
  const scrapeHeaders = { Authorization: `Bearer ${scrapeToken}` };
  assert.equal((await fetch(`${first.base}/metrics`, { headers: scrapeHeaders })).status, 200);
  assert.equal((await fetch(`${first.base}/metrics`, { headers: first.headers })).status, 401);
  assert.equal((await fetch(`${first.base}/internal/docker-observations`, { headers: scrapeHeaders })).status, 401);
  const [observedA] = await first.read();
  const startedAt = await docker("inspect", "--format", "{{.State.StartedAt}}", a.containerId);
  assert.equal(observedA.dockerStartedAt, startedAt);
  assert.equal(observedA.containerId, a.containerId);
  assert.equal(observedA.workspaceId, a.workspaceId);
  assert.equal(observedA.values.running, 1);
  assert.ok(observedA.values.usage > 0);
  assert.equal(observedA.values.limit, 96 * 1024 * 1024);
  assert.equal(observedA.values.utilization, observedA.values.usage / observedA.values.limit);
  assert.ok(observedA.collectedAtMs <= Date.now());
  const frozen = await source();
  assert.ok(Object.isFrozen(frozen) && Object.isFrozen(frozen[0]) && Object.isFrozen(frozen[0].values));
  assert.equal(frozen[0].assignmentIncarnation, observedA.assignmentIncarnation);

  const temp = await mkdtemp(join(tmpdir(), "cloudpilot-observation-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const path = join(temp, "inventory.json");
  const configure = (entry) => writeFile(path, JSON.stringify({ containers: [entry] }));
  const processes = new Set();
  t.after(async () => {
    await Promise.all([...processes].map(async (child) => {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }));
  });
  async function startCollector() {
    const child = spawn(process.execPath, ["--input-type=module"], {
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, FIXTURE_OBSERVATION_TOKEN: token, FIXTURE_SCRAPE_TOKEN: scrapeToken },
    });
    processes.add(child);
    child.once("exit", () => processes.delete(child));
    const lines = createInterface({ input: child.stdout });
    const port = Promise.race([
      once(lines, "line").then(([line]) => Number(line)),
      once(child, "exit").then(() => { throw new Error("Fixture collector exited before listening"); }),
    ]);
    child.stdin.end(`
      import { readFileSync } from "node:fs";
      import { createMetricsRegistry, createMetricsServer } from "@cloudpilot/metrics";
      import { validateInventory } from ${JSON.stringify(new URL("../collectors.mjs", import.meta.url).href)};
      import { createDockerObservationSource } from ${JSON.stringify(new URL("../observations.mjs", import.meta.url).href)};
      const { containers } = JSON.parse(readFileSync(${JSON.stringify(path)}, "utf8"));
      const read = createDockerObservationSource(validateInventory(containers));
      const server = createMetricsServer(createMetricsRegistry(false), process.env.FIXTURE_SCRAPE_TOKEN,
        { token: process.env.FIXTURE_OBSERVATION_TOKEN, read });
      server.listen(0, "127.0.0.1", () => console.log(server.address().port));
    `);
    const base = `http://127.0.0.1:${await port}`;
    return {
      async stop() {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      },
      async read() {
        const result = await fetch(`${base}/internal/docker-observations`, {
          headers: first.headers, signal: AbortSignal.timeout(5000),
        });
        assert.equal(result.status, 200);
        return (await result.json())[0];
      },
    };
  }

  await configure(a);
  const original = await startCollector();
  const processA = await original.read();
  await configure(b);
  const whileRunning = await original.read();
  assert.equal(whileRunning.workspaceId, a.workspaceId);
  assert.equal(whileRunning.assignmentIncarnation, processA.assignmentIncarnation);
  await original.stop();

  const reassigned = await startCollector();
  const observedB = await reassigned.read();
  assert.equal(observedB.workspaceId, b.workspaceId);
  assert.equal(observedB.slot, processA.slot);
  assert.equal(observedB.values.limit, undefined);
  assert.equal(observedB.values.utilization, undefined);
  await configure(a);
  assert.equal((await reassigned.read()).workspaceId, b.workspaceId);
  await reassigned.stop();

  const restored = await startCollector();
  const restoredA = await restored.read();
  await restored.stop();
  const unchanged = await startCollector();
  const unchangedA = await unchanged.read();
  await unchanged.stop();
  const incarnations = [processA, observedB, restoredA, unchangedA];
  assert.equal(restoredA.workspaceId, a.workspaceId);
  assert.equal(unchangedA.workspaceId, a.workspaceId);
  assert.equal(new Set(incarnations.map((o) => o.collectorIncarnation)).size, 4);
  assert.equal(new Set(incarnations.map((o) => o.assignmentIncarnation)).size, 4);

  let captureHistory;
  let readHistory;
  if (process.env.CLOUDPILOT_HISTORY_DOCKER_TEST === "1") {
    const { createMetricsServer: createHistoryServer } = await import("../../metrics/src/index.ts");
    const { createObservationHistory } = await import("../history.mjs");
    const { CollectorObservationClient } = await import("../../../apps/api/src/monitoring/collector-observations.ts");
    const history = createObservationHistory(createDockerObservationSource(active, { includeCpu: true }));
    const server = createHistoryServer(createMetricsRegistry(false), scrapeToken, { token, read: source, history: history.read });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }));
    t.after(history.stop);
    const port = server.address().port;
    const client = new CollectorObservationClient(token, port);
    const from = Date.now() - 1000;
    const endpoint = `http://127.0.0.1:${port}/internal/docker-history/${a.runtimeInstanceId}/${from}/${Date.now()}`;
    assert.equal((await fetch(endpoint, { headers: scrapeHeaders })).status, 401);
    readHistory = () => client.readHistory(a.runtimeInstanceId, from, Date.now());
    captureHistory = history.sample;
    await captureHistory();
    await captureHistory();
    const rows = await readHistory();
    assert.equal(rows.length, 2);
    assert.deepEqual(await client.readHistory(b.runtimeInstanceId, from, Date.now()), []);
    assert.ok(rows[0].cpuNs > 0 && rows[1].cpuNs >= rows[0].cpuNs);
    assert.equal(rows[0].assignmentIncarnation, rows[1].assignmentIncarnation);
  }

  await docker("restart", "-t", "0", a.containerId);
  const [restarted] = await first.read();
  assert.equal(restarted.containerId, observedA.containerId);
  assert.notEqual(restarted.dockerStartedAt, observedA.dockerStartedAt);
  assert.notEqual(restarted.assignmentIncarnation, observedA.assignmentIncarnation);
  assert.equal(restarted.collectorIncarnation, observedA.collectorIncarnation);

  if (captureHistory) {
    await captureHistory();
    const rows = await readHistory();
    assert.equal(rows.length, 3);
    assert.equal(rows[2].containerId, rows[1].containerId);
    assert.notEqual(rows[2].dockerStartedAt, rows[1].dockerStartedAt);
    assert.notEqual(rows[2].assignmentIncarnation, rows[1].assignmentIncarnation);
  }

  failStats = true;
  assert.deepEqual(await first.read(), []);
  failStats = false;
  const [reestablished] = await first.read();
  assert.notEqual(reestablished.assignmentIncarnation, restarted.assignmentIncarnation);
  assert.ok(reestablished.sequence > restarted.sequence);
  removeAfterStats = true;
  assert.deepEqual(await first.read(), []);
  if (captureHistory) {
    await captureHistory();
    assert.equal((await readHistory()).length, 3);
  }
});
