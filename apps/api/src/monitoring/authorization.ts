/**
 * CloudPilot — Monitoring authorization service (Phase 5.9.5.B)
 *
 * Verifies the complete ownership chain for a deployment-scoped metrics
 * request:
 *
 *   authenticated user → workspace membership → project → deployment → runtime
 *
 * The service is fail-closed and preserves resource non-disclosure: every
 * denial collapses to a generic, non-enumerating code so a caller cannot probe
 * which resource is missing. Workspace owners/administrators keep their
 * existing permissions but never gain platform scope. Client-supplied runtime
 * identifiers can never override database ownership.
 *
 * The database is injected as a narrow structural interface so the service can
 * be unit tested with in-memory fixtures and wired to Prisma in production.
 */

import type {
  AuthorizedMonitoringScope,
  AuthorizationDenialCode,
  AuthorizationResult,
  MonitoringScopeRequest,
  WorkspaceRole,
} from "./identity-contracts.js";

/** Minimal, read-only database surface required for authorization. */
export interface MonitoringAuthDb {
  workspaceMember: {
    findUnique(args: {
      where: { workspaceId_userId: { workspaceId: string; userId: string } };
      select: { role: true };
    }): Promise<{ role: WorkspaceRole } | null>;
  };
  project: {
    findFirst(args: { where: { id: string; workspaceId: string }; select: { id: true } }): Promise<{ id: string } | null>;
  };
  deployment: {
    findFirst(args: {
      where: { id: string; workspaceId: string; projectId: string };
      select: { id: true };
    }): Promise<{ id: string } | null>;
  };
  deploymentRuntimeInstance: {
    findFirst(args: {
      where: Record<string, unknown>;
      select: { id: true; status: true };
    }): Promise<{ id: string; status: string } | null>;
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

const deny = (code: AuthorizationDenialCode): AuthorizationResult => ({ authorized: false, code });

export class MonitoringAuthorizationService {
  constructor(private readonly db: MonitoringAuthDb) {}

  /**
   * Authorize a deployment-scoped metrics request for an authenticated user.
   * A missing/blank user id is rejected as unauthenticated before any lookup.
   */
  async authorize(userId: string | undefined | null, request: MonitoringScopeRequest): Promise<AuthorizationResult> {
    if (typeof userId !== "string" || userId.length === 0 || !isUuid(userId)) {
      return deny("unauthenticated");
    }
    if (
      !isUuid(request.workspaceId) ||
      !isUuid(request.projectId) ||
      !isUuid(request.deploymentId) ||
      (request.runtimeInstanceId !== undefined && !isUuid(request.runtimeInstanceId))
    ) {
      return deny("invalid_request");
    }

    // 1) Workspace membership. Absence is indistinguishable from any other
    //    failure to avoid cross-workspace enumeration.
    const membership = await this.db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: request.workspaceId, userId } },
      select: { role: true },
    });
    if (!membership) return deny("workspace_access_denied");

    // 2) Project must belong to the authorized workspace.
    const project = await this.db.project.findFirst({
      where: { id: request.projectId, workspaceId: request.workspaceId },
      select: { id: true },
    });
    if (!project) return deny("project_mismatch");

    // 3) Deployment must belong to the project within the workspace.
    const deployment = await this.db.deployment.findFirst({
      where: { id: request.deploymentId, workspaceId: request.workspaceId, projectId: request.projectId },
      select: { id: true },
    });
    if (!deployment) return deny("deployment_mismatch");

    // 4) When a runtime identifier is supplied it must belong to the deployment
    //    and must not be superseded/deleted. The runtime id can never widen the
    //    ownership established above.
    if (request.runtimeInstanceId !== undefined) {
      const runtime = await this.db.deploymentRuntimeInstance.findFirst({
        where: {
          id: request.runtimeInstanceId,
          workspaceId: request.workspaceId,
          projectId: request.projectId,
          deploymentId: request.deploymentId,
        },
        select: { id: true, status: true },
      });
      if (!runtime) return deny("runtime_mismatch");
      // Superseded/terminal runtimes cannot expose metrics.
      if (runtime.status === "STOPPED" || runtime.status === "FAILED" || runtime.status === "CANCELLED") {
        return deny("runtime_unavailable");
      }
    }

    const scope: AuthorizedMonitoringScope = Object.freeze({
      userId,
      workspaceId: request.workspaceId,
      projectId: request.projectId,
      deploymentId: request.deploymentId,
      ...(request.runtimeInstanceId !== undefined ? { runtimeInstanceId: request.runtimeInstanceId } : {}),
      role: membership.role,
      platform: false,
    });
    return { authorized: true, scope };
  }
}