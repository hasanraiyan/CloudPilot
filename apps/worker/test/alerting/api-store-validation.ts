import { randomUUID } from "node:crypto";
import { prisma } from "@cloudpilot/database";
import * as store from "../../../api/src/alerting/http-store.js";

const userId = randomUUID();
const wsId = randomUUID();
const projectId = randomUUID();
const deploymentId = randomUUID();
const sessionId = randomUUID();
const ruleId = randomUUID();
const targetKey = "e1-api-ack-target";
const incidentId = randomUUID();

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

(async () => {
  try {
    // Identity check: must be the disposable DB, NOT primary 5433.
    const ident = await prisma.$queryRaw<{ db: string; port: string }[]>`
      SELECT current_database() AS db, inet_server_port() AS port`;
    assert(ident[0].db === "alert_e1_a1b2c3d4e5f6", `wrong db ${ident[0].db}`);
    assert(Number(ident[0].port) === 5432, `unexpected port ${ident[0].port}`);
    console.log("API DB identity:", JSON.stringify(ident[0]));

    // Idempotent seed cleanup on the disposable DB.
    await prisma.$executeRaw`TRUNCATE alert_events, alert_incidents, alert_evaluation_states, alert_rules, sessions, workspace_members, deployments, projects, workspaces, users RESTART IDENTITY CASCADE`;

    // Seed domain resources.
    await prisma.$executeRaw`INSERT INTO workspaces (id, name, slug, "createdAt", "updatedAt") VALUES (${userId}, 'ws', 'ws-seed', now(), now())`;
    await prisma.$executeRaw`INSERT INTO workspaces (id, name, slug, "createdAt", "updatedAt") VALUES (${wsId}, 'WS', 'ws-api', now(), now())`;
    await prisma.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${userId}, 'u@test.invalid', now())`;
    await prisma.$executeRaw`INSERT INTO projects (id, "workspaceId", name, slug, "createdAt", "updatedAt") VALUES (${projectId}, ${wsId}, 'P', 'p', now(), now())`;
    await prisma.$executeRaw`INSERT INTO deployments (id, "workspaceId", "projectId", environment, status, "triggeredByUserId", "createdAt", "updatedAt") VALUES (${deploymentId}, ${wsId}, ${projectId}, 'PRODUCTION', 'RUNNING', ${userId}, now(), now())`;
    // Active non-revoked non-expired session.
    const tokenHash = "t-" + randomUUID().replaceAll("-", "");
    const csrfHash = "c-" + randomUUID().replaceAll("-", "");
    await prisma.$executeRaw`INSERT INTO sessions (id, "userId", "tokenHash", "csrfHash", "activeWorkspaceId", "revokedAt", "expiresAt", "createdAt") VALUES (${sessionId}, ${userId}, ${tokenHash}, ${csrfHash}, ${wsId}, null, now() + interval '1 hour', now())`;
    await prisma.$executeRaw`INSERT INTO workspace_members ("workspaceId", "userId", role, "createdAt", "updatedAt") VALUES (${wsId}, ${userId}, 'OWNER', now(), now())`;
    // Enabled WORKSPACE alert rule + evaluation target + ACTIVE incident.
    await prisma.$executeRaw`INSERT INTO alert_rules (id, name, scope, "workspaceId", "projectId", category, unit, severity, comparison, threshold, "windowSeconds", "requiredObservations", "recoveryObservations", enabled, "createdAt", "updatedAt") VALUES (${ruleId}, 'API Rule', 'WORKSPACE', ${wsId}, ${projectId}, 'CPU_HIGH', 'percentage', 'WARNING', 'GT', 80, 60, 3, 3, true, now(), now())`;
    await prisma.$executeRaw`INSERT INTO alert_evaluation_states ("id", "ruleId", "targetKey", scope, "workspaceId", "projectId", "deploymentId", "runtimeInstanceId", "runtimeGeneration", "nextEvaluateAt", "createdAt", "updatedAt") VALUES (${randomUUID()}, ${ruleId}, ${targetKey}, 'WORKSPACE', ${wsId}, ${projectId}, ${deploymentId}, null, 1, now(), now(), now())`;
    await prisma.$executeRaw`INSERT INTO alert_incidents (id, "ruleId", fingerprint, scope, "workspaceId", "projectId", "deploymentId", state, severity, "occurrenceCount", "firstObservedAt", "lastObservedAt", "createdAt", "updatedAt") VALUES (${incidentId}, ${ruleId}, ${"a".repeat(64)}, 'WORKSPACE', ${wsId}, ${projectId}, ${deploymentId}, 'ACTIVE', 'WARNING', 1, now(), now(), now(), now())`;

    const principal = { userId, sessionId };
    const access = { scope: "WORKSPACE" as const, workspaceId: wsId };

    // 1. Authenticated session resolves.
    const session = await store.readAlertSession(prisma, principal, false);
    assert(session?.activeWorkspaceId === wsId, "session not resolved");
    console.log("PASS authenticated session resolves");

    // 2. Workspace membership (OWNER) resolves for mutation.
    const membership = await store.readAlertMembership(prisma, principal, wsId, true);
    assert(membership?.role === "OWNER", "membership not resolved");
    console.log("PASS workspace membership resolves");

    // 3. Overview returns counts.
    const ov = await store.overview(prisma, access, {});
    assert(typeof ov.counts.active === "number", "overview missing active");
    console.log("PASS overview counts:", JSON.stringify(ov.counts));

    // 4. Incidents list returns the incident.
    const incList = await store.incidents(prisma, access, { limit: 10 });
    assert(incList.items.length === 1, `expected 1 incident, got ${incList.items.length}`);
    console.log("PASS incidents list:", incList.items.length);

    // 5. Single incident resolves.
    const inc = await store.incident(prisma, access, incidentId);
    assert(inc?.id === incidentId && inc.state === "ACTIVE", "incident not found");
    console.log("PASS single incident:", inc.state);

    // 6. Lock + acknowledge with attribution.
    const locked = await store.lockIncident(prisma, access, incidentId);
    assert(locked?.state === "ACTIVE", "lock failed");
    const acked = await store.acknowledge(prisma, access, incidentId, userId);
    assert(acked.state === "ACKNOWLEDGED", "ack did not set ACKNOWLEDGED");
    assert(acked.acknowledgedBy === userId, `ack attribution wrong: ${acked.acknowledgedBy}`);
    console.log("PASS acknowledge attribution:", acked.acknowledgedBy);

    // 7. Event dedup: exactly one ACKNOWLEDGED event for this incident.
    const events = await store.events(prisma, access, incidentId, 10);
    const ackedEvents = events.items.filter((e: any) => e.type === "ACKNOWLEDGED");
    assert(ackedEvents.length === 1, `expected 1 ACKNOWLEDGED event, got ${ackedEvents.length}`);
    console.log("PASS event dedup: 1 ACKNOWLEDGED event");

    // 8. Resolve history: mark resolved + RESOLVED event, verify queryable.
    await prisma.$executeRaw`UPDATE alert_incidents SET state='RESOLVED', "resolvedAt"=(clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3), "resolutionReason"='recovered', "updatedAt"=(clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3) WHERE id=${incidentId}`;
    await prisma.$executeRaw`INSERT INTO alert_events (id, "incidentId", type, "actorId", "createdAt") VALUES (${randomUUID()}, ${incidentId}, 'RESOLVED', ${userId}, now())`;
    const resolved = await store.incident(prisma, access, incidentId);
    assert(resolved?.state === "RESOLVED", "resolve not persisted");
    const hist = await store.events(prisma, access, incidentId, 10);
    const types = hist.items.map((e: any) => e.type);
    assert(types.includes("ACKNOWLEDGED") && types.includes("RESOLVED"), `history wrong: ${JSON.stringify(types)}`);
    console.log("PASS resolved history:", JSON.stringify(types));

    console.log("\nRESULT: API store validation PASSED");
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => {
  console.error("FAIL", e);
  process.exit(1);
});
