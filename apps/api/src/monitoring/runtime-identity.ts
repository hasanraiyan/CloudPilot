/**
 * Match database runtime ownership against evidence from an active collector.
 * The config file itself cannot attest a binding.
 */

import {
  type AuthorizedMonitoringScope,
  type IdentityResolution,
  type RuntimeSlotBinding,
  type VerifiedRuntimeMetricIdentity,
} from "./identity-contracts.js";
import { containerNamesEqual } from "./container-name.js";

/** Read-only view of the collector slot inventory. */
export interface SlotBindingSource {
  read(): Promise<readonly RuntimeSlotBinding[]>;
}

export interface RuntimeIdentityDb {
  deploymentRuntimeInstance: {
    findFirst(args: {
      where: Record<string, unknown>;
      select: Record<string, true>;
      orderBy?: Record<string, unknown>;
    }): Promise<RuntimeRow | null>;
  };
}

export type RuntimeRow = Readonly<{
  id: string;
  workspaceId: string;
  projectId: string;
  deploymentId: string;
  runtimeAttempt: number;
  status: string;
  containerId: string | null;
  containerName: string | null;
  startedAt: Date | null;
  createdAt: Date;
}>;

const ACTIVE_RUNTIME_STATUS = "RUNNING";
const TERMINAL_STATUSES = new Set(["STOPPED", "FAILED", "CANCELLED"]);

const runtimeSelect = {
  id: true,
  workspaceId: true,
  projectId: true,
  deploymentId: true,
  runtimeAttempt: true,
  status: true,
  containerId: true,
  containerName: true,
  startedAt: true,
  createdAt: true,
} as const;

/** Desired inventory on disk cannot attest an active assignment. */
export class ConfigFileSlotBindingSource implements SlotBindingSource {
  constructor(_configPath?: string) {}

  async read(): Promise<readonly RuntimeSlotBinding[]> {
    return [];
  }
}

export class RuntimeMetricIdentityResolver {
  constructor(
    private readonly db: RuntimeIdentityDb,
    private readonly bindings: SlotBindingSource,
  ) {}

  async resolveRuntime(scope: AuthorizedMonitoringScope): Promise<
    { ok: true; runtime: RuntimeRow } | Extract<IdentityResolution, { ok: false }>
  > {
    const runtime = await this.loadRuntime(scope);
    if (!runtime) return { ok: false, code: "missing_runtime" };

    // Superseded: a newer active attempt for the same deployment exists.
    const newer = await this.db.deploymentRuntimeInstance.findFirst({
      where: {
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        deploymentId: scope.deploymentId,
        status: ACTIVE_RUNTIME_STATUS,
        runtimeAttempt: { gt: runtime.runtimeAttempt },
      },
      select: { id: true },
      orderBy: { runtimeAttempt: "desc" },
    });
    if (newer) return { ok: false, code: "runtime_superseded" };

    if (TERMINAL_STATUSES.has(runtime.status)) return { ok: false, code: "runtime_not_active" };
    if (runtime.status !== ACTIVE_RUNTIME_STATUS) return { ok: false, code: "runtime_not_active" };

    if (!runtime.containerId || !runtime.containerName) return { ok: false, code: "slot_unbound" };

    return { ok: true, runtime };
  }

  /** Match the authorized runtime to a binding snapshot at the observation time. */
  async resolve(scope: AuthorizedMonitoringScope, nowMs = Date.now()): Promise<IdentityResolution> {
    const resolution = await this.resolveRuntime(scope);
    if (!resolution.ok) return resolution;
    const { runtime } = resolution;
    const bindings = await this.bindings.read();
    const match = bindings.find(
      (binding) =>
        binding.runtimeInstanceId === runtime.id &&
        binding.workspaceId === scope.workspaceId &&
        binding.projectId === scope.projectId &&
        binding.deploymentId === scope.deploymentId &&
        binding.containerId === runtime.containerId &&
        containerNamesEqual(binding.containerName, runtime.containerName) &&
        binding.attempt === runtime.runtimeAttempt,
    );
    // No trustworthy slot binding: fail closed rather than guess a slot.
    if (!match) return { ok: false, code: "identity_mismatch" };

    if (!Number.isFinite(match.ownershipValidFromMs) ||
        match.ownershipValidFromMs <= 0 || match.ownershipValidFromMs > nowMs) {
      return { ok: false, code: "unavailable" };
    }

    const identity: VerifiedRuntimeMetricIdentity = Object.freeze({
      workspaceId: scope.workspaceId,
      projectId: scope.projectId,
      deploymentId: scope.deploymentId,
      runtimeInstanceId: runtime.id,
      runtimeAttempt: runtime.runtimeAttempt,
      slot: match.slot,
      epoch: match.epoch,
      containerId: match.containerId,
      ownershipValidFromMs: match.ownershipValidFromMs,
      resolvedAtMs: nowMs,
    });
    return { ok: true, identity };
  }

  private async loadRuntime(scope: AuthorizedMonitoringScope): Promise<RuntimeRow | null> {
    if (scope.runtimeInstanceId !== undefined) {
      return this.db.deploymentRuntimeInstance.findFirst({
        where: {
          id: scope.runtimeInstanceId,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          deploymentId: scope.deploymentId,
        },
        select: runtimeSelect,
      });
    }
    return this.db.deploymentRuntimeInstance.findFirst({
      where: {
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        deploymentId: scope.deploymentId,
      },
      select: runtimeSelect,
      orderBy: { runtimeAttempt: "desc" },
    });
  }
}