import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ConfigFileSlotBindingSource,
  RuntimeMetricIdentityResolver,
  type RuntimeIdentityDb,
  type RuntimeRow,
  type SlotBindingSource,
} from "../src/monitoring/runtime-identity.js";
import type { AuthorizedMonitoringScope, RuntimeSlotBinding } from "../src/monitoring/identity-contracts.js";

const WS = "11111111-1111-4111-8111-111111111111";
const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DEPLOY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RUNTIME = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CONTAINER = "a".repeat(64);
const IMAGE = `sha256:${"b".repeat(64)}`;
const STARTED = new Date("2026-11-29T00:00:00.000Z");
const NOW = STARTED.getTime() + 60_000;

const scope = (over: Partial<AuthorizedMonitoringScope> = {}): AuthorizedMonitoringScope => ({
  userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  workspaceId: WS,
  projectId: PROJECT,
  deploymentId: DEPLOY,
  role: "MEMBER",
  platform: false,
  ...over,
});

function row(over: Partial<RuntimeRow> = {}): RuntimeRow {
  return {
    id: RUNTIME,
    workspaceId: WS,
    projectId: PROJECT,
    deploymentId: DEPLOY,
    runtimeAttempt: 1,
    status: "RUNNING",
    containerId: CONTAINER,
    containerName: `/cloudpilot-${PROJECT}-${DEPLOY}-1`,
    startedAt: STARTED,
    createdAt: STARTED,
    ...over,
  };
}

function db(rows: RuntimeRow[], opts: { newerActive?: boolean } = {}): RuntimeIdentityDb {
  return {
    deploymentRuntimeInstance: {
      findFirst: async (args) => {
        const where = args.where as Record<string, unknown>;
        if (where.runtimeAttempt && typeof where.runtimeAttempt === "object") {
          return opts.newerActive ? row({ id: "newer", runtimeAttempt: 2 }) : null;
        }
        if (typeof where.id === "string") return rows.find((r) => r.id === where.id) ?? null;
        // latest attempt for the deployment
        return [...rows].sort((a, b) => b.runtimeAttempt - a.runtimeAttempt)[0] ?? null;
      },
    },
  };
}

function binding(over: Partial<RuntimeSlotBinding> = {}): RuntimeSlotBinding {
  return {
    slot: 3,
    epoch: 12345,
    ownershipValidFromMs: STARTED.getTime(),
    containerId: CONTAINER,
    imageId: IMAGE,
    containerName: `/cloudpilot-${PROJECT}-${DEPLOY}-1`,
    workspaceId: WS,
    projectId: PROJECT,
    deploymentId: DEPLOY,
    runtimeInstanceId: RUNTIME,
    attempt: 1,
    ...over,
  };
}

function source(bindings: RuntimeSlotBinding[]): SlotBindingSource {
  return { read: async () => bindings };
}

test("correct runtime-to-slot mapping resolves a verified identity", async () => {
  const resolver = new RuntimeMetricIdentityResolver(db([row()]), source([binding()]));
  const result = await resolver.resolve(scope(), NOW);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.identity.slot, 3);
    assert.equal(result.identity.epoch, 12345);
    assert.equal(result.identity.ownershipValidFromMs, STARTED.getTime());
    assert.equal(result.identity.containerId, CONTAINER);
  }
});

test("missing runtime fails closed", async () => {
  const resolver = new RuntimeMetricIdentityResolver(db([]), source([binding()]));
  assert.deepEqual(await resolver.resolve(scope(), NOW), { ok: false, code: "missing_runtime" });
});

test("stopped runtime is not active", async () => {
  const resolver = new RuntimeMetricIdentityResolver(db([row({ status: "STOPPED" })]), source([binding()]));
  assert.deepEqual(await resolver.resolve(scope(), NOW), { ok: false, code: "runtime_not_active" });
});

test("superseded runtime (newer active attempt) is rejected when resolving latest", async () => {
  const resolver = new RuntimeMetricIdentityResolver(db([row()], { newerActive: true }), source([binding()]));
  assert.deepEqual(await resolver.resolve(scope(), NOW), { ok: false, code: "runtime_superseded" });
});

test("container replacement (different containerId) fails identity match", async () => {
  const resolver = new RuntimeMetricIdentityResolver(
    db([row({ containerId: "c".repeat(64) })]),
    source([binding()]),
  );
  assert.deepEqual(await resolver.resolve(scope(), NOW), { ok: false, code: "identity_mismatch" });
});

test("database StartedAt cannot substitute for collector ownership time", async () => {
  const later = new Date(STARTED.getTime() + 30_000);
  const resolver = new RuntimeMetricIdentityResolver(db([row({ startedAt: later })]), source([
    binding({ ownershipValidFromMs: Number.NaN }),
  ]));
  assert.deepEqual(await resolver.resolve(scope(), NOW), { ok: false, code: "unavailable" });
});

test("explicitly selecting an older running runtime cannot bypass supersession", async () => {
  const resolver = new RuntimeMetricIdentityResolver(db([row()], { newerActive: true }), source([binding()]));
  assert.deepEqual(await resolver.resolve(scope({ runtimeInstanceId: RUNTIME }), NOW), {
    ok: false, code: "runtime_superseded",
  });
});

test("runtime without a container is slot_unbound", async () => {
  const resolver = new RuntimeMetricIdentityResolver(db([row({ containerId: null })]), source([binding()]));
  assert.deepEqual(await resolver.resolve(scope(), NOW), { ok: false, code: "slot_unbound" });
});

test("slot reuse across workspaces never matches a foreign binding", async () => {
  // Same slot 3, but the binding belongs to another workspace/runtime.
  const foreign = binding({ workspaceId: "99999999-9999-4999-8999-999999999999", runtimeInstanceId: "other" });
  const resolver = new RuntimeMetricIdentityResolver(db([row()]), source([foreign]));
  assert.deepEqual(await resolver.resolve(scope(), NOW), { ok: false, code: "identity_mismatch" });
});

test("real config source rejects desired inventory before and after replacement and restoration", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cloudpilot-slot-audit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "inventory.json");
  const resolver = new RuntimeMetricIdentityResolver(db([row()]), new ConfigFileSlotBindingSource(path));
  const a = JSON.stringify({ containers: [binding()] });
  const b = JSON.stringify({ containers: [binding({ workspaceId: "22222222-2222-4222-8222-222222222222" })] });
  for (const contents of [a, b, a]) {
    await writeFile(path, contents);
    assert.deepEqual(await resolver.resolve(scope(), NOW), { ok: false, code: "identity_mismatch" });
  }
});

test("missing identity evidence (empty inventory) fails closed", async () => {
  const resolver = new RuntimeMetricIdentityResolver(db([row()]), source([]));
  assert.deepEqual(await resolver.resolve(scope(), NOW), { ok: false, code: "identity_mismatch" });
});