import assert from "node:assert/strict";
import test from "node:test";

import { MonitoringAuthorizationService, type MonitoringAuthDb } from "../src/monitoring/authorization.js";
import type { WorkspaceRole } from "../src/monitoring/identity-contracts.js";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DEPLOY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RUNTIME = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

type Row = { role: WorkspaceRole };

function makeDb(opts: {
  role?: WorkspaceRole | null;
  projectWorkspace?: string;
  deployWorkspace?: string;
  deployProject?: string;
  runtime?: { id: string; status: string } | null;
} = {}): MonitoringAuthDb {
  return {
    workspaceMember: {
      findUnique: async () => (opts.role ? { role: opts.role } : null),
    },
    project: {
      findFirst: async () => (opts.projectWorkspace === WS_B ? null : { id: PROJECT }),
    },
    deployment: {
      findFirst: async () =>
        opts.deployWorkspace === WS_B || opts.deployProject === "other" ? null : { id: DEPLOY },
    },
    deploymentRuntimeInstance: {
      findFirst: async () => opts.runtime === undefined ? { id: RUNTIME, status: "RUNNING" } : opts.runtime,
    },
  } as MonitoringAuthDb;
}

const req = (over: Partial<{ workspaceId: string; projectId: string; deploymentId: string; runtimeInstanceId: string }> = {}) => ({
  workspaceId: WS_A,
  projectId: PROJECT,
  deploymentId: DEPLOY,
  ...over,
});

test("authorized workspace member (no runtime id) succeeds without platform scope", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: "MEMBER" }));
  const result = await svc.authorize(USER, req());
  assert.equal(result.authorized, true);
  if (result.authorized) {
    assert.equal(result.scope.role, "MEMBER");
    assert.equal(result.scope.platform, false);
    assert.equal(result.scope.runtimeInstanceId, undefined);
  }
});

test("workspace owner is authorized but never gains platform scope", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: "OWNER" }));
  const result = await svc.authorize(USER, req());
  assert.equal(result.authorized, true);
  if (result.authorized) assert.equal(result.scope.platform, false);
});

test("workspace admin is authorized but never gains platform scope", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: "ADMIN" }));
  const result = await svc.authorize(USER, req());
  assert.equal(result.authorized, true);
  if (result.authorized) assert.equal(result.scope.platform, false);
});

test("unauthenticated user is rejected", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: "MEMBER" }));
  assert.deepEqual(await svc.authorize(undefined, req()), { authorized: false, code: "unauthenticated" });
  assert.deepEqual(await svc.authorize("", req()), { authorized: false, code: "unauthenticated" });
});

test("cross-workspace access is rejected", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: null }));
  const result = await svc.authorize(USER, req());
  assert.deepEqual(result, { authorized: false, code: "workspace_access_denied" });
});

test("project belonging to another workspace is rejected", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: "MEMBER", projectWorkspace: WS_B }));
  assert.deepEqual(await svc.authorize(USER, req()), { authorized: false, code: "project_mismatch" });
});

test("deployment/project mismatch is rejected", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: "MEMBER", deployProject: "other" }));
  assert.deepEqual(await svc.authorize(USER, req()), { authorized: false, code: "deployment_mismatch" });
});

test("client-supplied runtime id from another deployment is rejected", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: "MEMBER", runtime: null }));
  const result = await svc.authorize(USER, req({ runtimeInstanceId: RUNTIME }));
  assert.deepEqual(result, { authorized: false, code: "runtime_mismatch" });
});

test("authorized runtime id belonging to the deployment succeeds", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: "MEMBER", runtime: { id: RUNTIME, status: "RUNNING" } }));
  const result = await svc.authorize(USER, req({ runtimeInstanceId: RUNTIME }));
  assert.equal(result.authorized, true);
});

test("deleted/superseded (terminal) runtime cannot expose metrics", async () => {
  for (const status of ["STOPPED", "FAILED", "CANCELLED"]) {
    const svc = new MonitoringAuthorizationService(makeDb({ role: "MEMBER", runtime: { id: RUNTIME, status } }));
    assert.deepEqual(
      await svc.authorize(USER, req({ runtimeInstanceId: RUNTIME })),
      { authorized: false, code: "runtime_unavailable" },
      status,
    );
  }
});

test("malformed identifiers are rejected as invalid_request", async () => {
  const svc = new MonitoringAuthorizationService(makeDb({ role: "MEMBER" }));
  assert.deepEqual(await svc.authorize(USER, req({ projectId: "not-a-uuid" })), { authorized: false, code: "invalid_request" });
});