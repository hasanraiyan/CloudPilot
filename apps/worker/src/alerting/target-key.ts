/**
 * CloudPilot — Deterministic alert evaluation target key (Phase 5.9.7.B)
 *
 * One durable evaluation-state row exists per logical target. The key is a
 * bounded, deterministic function of the rule and the resource identity so that
 * every scheduler replica converges on the same row (uniqueness is enforced by
 * the `alert_evaluation_states.targetKey` unique constraint). Invalid parts
 * yield null and the target is skipped — never coerced.
 */

import { createHash } from "node:crypto";
import type { FingerprintParts } from "./domain/contracts.js";
import { isValidFingerprintParts } from "./domain/fingerprint.js";

/** Maximum persisted key length (matches the aes_target_len_chk CHECK). */
export const MAX_TARGET_KEY_LENGTH = 512;

function canonical(parts: FingerprintParts): string {
  const d = (v: string | number | null | undefined) => (v === undefined || v === null ? null : v);
  return JSON.stringify([
    parts.ruleId,
    parts.scope,
    d(parts.workspaceId),
    d(parts.projectId),
    d(parts.deploymentId),
    d(parts.runtimeInstanceId),
    d(parts.runtimeGeneration),
    parts.signal,
  ]);
}

/**
 * Stable target key: `<ruleId>/<signal>/<sha256>`. Bounded well under 512 chars
 * (36 + 1 + 128 + 1 + 64 = 230). Returns null for invalid parts.
 */
export function computeTargetKey(parts: FingerprintParts): string | null {
  if (!isValidFingerprintParts(parts)) return null;
  const hex = createHash("sha256").update(canonical(parts)).digest("hex");
  const key = `${parts.ruleId}/${parts.signal}/${hex}`;
  return key.length >= 1 && key.length <= MAX_TARGET_KEY_LENGTH ? key : null;
}