/**
 * CloudPilot — Monitoring identity & authorization contracts (Phase 5.9.5.B)
 *
 * Backend-only typed contracts for the multi-tenant monitoring authorization
 * and runtime identity layer. These types never cross a public route in this
 * phase (MONITORING_API_ENABLED stays false). They make the ownership chain
 * explicit and make fail-closed outcomes representable without fabricating
 * data or exposing internal Docker identifiers to workspace users.
 */

export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

/**
 * The resource coordinates a caller requests metrics for. Every field is a
 * client-supplied hint only; none of them authorize access. The runtime
 * identifier is optional — when omitted the resolver selects the current
 * active runtime for the deployment.
 */
export type MonitoringScopeRequest = Readonly<{
  workspaceId: string;
  projectId: string;
  deploymentId: string;
  runtimeInstanceId?: string;
}>;

/**
 * A positively verified ownership scope. The authenticated user is a member of
 * the workspace, the project belongs to the workspace, the deployment belongs
 * to the project, and (when supplied) the runtime belongs to the deployment.
 *
 * `platform` is always false: ordinary workspace callers — including workspace
 * owners and administrators — never receive platform-global query scope.
 */
export type AuthorizedMonitoringScope = Readonly<{
  userId: string;
  workspaceId: string;
  projectId: string;
  deploymentId: string;
  runtimeInstanceId?: string;
  role: WorkspaceRole;
  platform: false;
}>;

export type AuthorizationDenialCode =
  | "unauthenticated"
  | "invalid_request"
  | "workspace_access_denied"
  | "project_mismatch"
  | "deployment_mismatch"
  | "runtime_mismatch"
  | "runtime_unavailable";

export type AuthorizationResult =
  | { readonly authorized: true; readonly scope: AuthorizedMonitoringScope }
  | { readonly authorized: false; readonly code: AuthorizationDenialCode };

/**
 * Evidence from the active collector. The epoch must identify a single
 * assignment incarnation, including collector and Docker restarts.
 */
export type RuntimeSlotBinding = Readonly<{
  slot: number;
  epoch: number;
  /** Verified start of this slot assignment and Docker incarnation. */
  ownershipValidFromMs: number;
  containerId: string;
  imageId: string;
  containerName: string;
  workspaceId: string;
  projectId: string;
  deploymentId: string;
  runtimeInstanceId: string;
  attempt: number;
}>;

/**
 * A positively verified runtime metric identity. The slot is trusted only for
 * the half-open ownership interval [ownershipValidFromMs, ∞) bounded above by
 * freshness. `containerId` is retained for internal verification only and is
 * never returned to workspace users.
 */
export type VerifiedRuntimeMetricIdentity = Readonly<{
  workspaceId: string;
  projectId: string;
  deploymentId: string;
  runtimeInstanceId: string;
  runtimeAttempt: number;
  slot: number;
  epoch: number;
  containerId: string;
  /** Earliest verified ownership time for this assignment incarnation. */
  ownershipValidFromMs: number;
  /** When the binding was observed by this resolver. */
  resolvedAtMs: number;
}>;

export type IdentityFailureCode =
  | "missing_runtime"
  | "runtime_not_active"
  | "runtime_superseded"
  | "identity_mismatch"
  | "slot_unbound"
  | "unavailable";

export type IdentityResolution =
  | { readonly ok: true; readonly identity: VerifiedRuntimeMetricIdentity }
  | { readonly ok: false; readonly code: IdentityFailureCode };

/**
 * Availability of a deployment-scoped metric result. Distinct from the
 * transport-level QueryStatus: these describe ownership/identity outcomes and
 * always fail closed (never zero-filled, never interpolated).
 */
export type MetricAvailability =
  | "available"
  | "missing_runtime"
  | "stale_identity"
  | "identity_mismatch"
  | "unsupported_historical"
  | "platform_restricted"
  | "unavailable";

export const MAX_SLOT = 8;
export const MIN_SLOT = 1;

export function isValidSlot(slot: unknown): slot is number {
  return typeof slot === "number" && Number.isInteger(slot) && slot >= MIN_SLOT && slot <= MAX_SLOT;
}