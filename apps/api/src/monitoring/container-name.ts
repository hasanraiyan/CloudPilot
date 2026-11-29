/**
 * Strict container-name canonicalization (Phase 5.9.6 fix).
 *
 * Docker reports container names with a single leading slash (for example
 * `/cloudpilot-<project>-<deployment>-<attempt>`), while CloudPilot persists
 * the same logical name without it. Identity comparison must treat exactly one
 * optional leading slash as equivalent and reject everything else.
 *
 * Rules:
 * - Accept a non-empty name with at most one leading slash.
 * - Strip exactly one leading slash for the canonical form.
 * - Reject empty/whitespace-only names, a bare "/", and multiple leading
 *   slashes as malformed.
 * - Distinct canonical forms are genuinely different names.
 */

/** Return the canonical name (no leading slash) or null when malformed. */
export function canonicalContainerName(name: string | null | undefined): string | null {
  if (typeof name !== "string") return null;
  let rest = name;
  if (rest.startsWith("/")) rest = rest.slice(1);
  // Reject a bare "/", empty, whitespace-only, or a second leading slash.
  if (rest.length === 0 || rest.trim().length === 0 || rest.startsWith("/")) return null;
  return rest;
}

/** True only when both names are well-formed and canonically identical. */
export function containerNamesEqual(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = canonicalContainerName(left);
  const b = canonicalContainerName(right);
  return a !== null && a === b;
}