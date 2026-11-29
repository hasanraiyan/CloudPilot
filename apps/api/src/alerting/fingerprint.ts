/**
 * CloudPilot — Alert deduplication fingerprint (Phase 5.9.7.A)
 *
 * Deterministic, pure fingerprint derived from the relevant identity parts of
 * an alert. The same logical alert always yields the same fingerprint so that
 * concurrent workers converge on a single unresolved incident (enforced in
 * PostgreSQL by a partial unique index). No secrets or high-cardinality raw
 * identifiers are persisted beyond the bounded parts supplied by the caller.
 */

import { createHash } from "node:crypto";
import type { FingerprintParts } from "./contracts.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Canonical, order-stable serialization of the defined parts only. */
function canonical(parts: FingerprintParts): string {
  const defined = (value: string | number | null | undefined) =>
    value === undefined || value === null ? null : value;
  return JSON.stringify([
    parts.ruleId,
    parts.scope,
    defined(parts.workspaceId),
    defined(parts.projectId),
    defined(parts.deploymentId),
    defined(parts.runtimeInstanceId),
    defined(parts.runtimeGeneration),
    parts.signal,
  ]);
}

export function isValidFingerprintParts(parts: FingerprintParts): boolean {
  if (typeof parts.ruleId !== "string" || !UUID.test(parts.ruleId)) return false;
  if (parts.scope !== "PLATFORM" && parts.scope !== "WORKSPACE") return false;
  if (typeof parts.signal !== "string" || parts.signal.length === 0 || parts.signal.length > 128) return false;
  // Workspace scope requires a workspace; platform scope must not carry one.
  if (parts.scope === "WORKSPACE" && (typeof parts.workspaceId !== "string" || !UUID.test(parts.workspaceId))) return false;
  if (parts.scope === "PLATFORM" && parts.workspaceId != null) return false;
  for (const id of [parts.projectId, parts.deploymentId, parts.runtimeInstanceId]) {
    if (id != null && (typeof id !== "string" || !UUID.test(id))) return false;
  }
  if (parts.runtimeGeneration != null && (!Number.isSafeInteger(parts.runtimeGeneration) || parts.runtimeGeneration < 0)) return false;
  return true;
}

/** 64-hex-character SHA-256 fingerprint, or null when the parts are invalid. */
export function alertFingerprint(parts: FingerprintParts): string | null {
  if (!isValidFingerprintParts(parts)) return null;
  return createHash("sha256").update(canonical(parts)).digest("hex");
}