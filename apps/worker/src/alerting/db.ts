/**
 * CloudPilot — Minimal SQL client abstraction (Phase 5.9.7.B)
 *
 * The alert scheduler is intentionally decoupled from any concrete driver so it
 * can be unit tested with in-memory fakes and wired to a real pool later. A
 * row is a plain string-keyed record; callers narrow/validate defensively.
 */

export type SqlRow = Record<string, unknown>;

export interface SqlResult {
  rows: SqlRow[];
  rowCount: number | null;
}

export interface SqlClient {
  query(text: string, params: readonly unknown[]): Promise<SqlResult>;
}

/**
 * Runs a callback inside a single transaction. Implementations pin one physical
 * connection for the duration (a pg Pool checks out a dedicated client), so the
 * callback and BEGIN/COMMIT/ROLLBACK all execute on the same session.
 */
export interface TransactionRunner {
  run<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
}

/** PostgreSQL unique-violation SQLSTATE, used for incident upsert races. */
export const UNIQUE_VIOLATION = "23505";

export function errorCode(error: unknown): string | null {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

/**
 * Run `fn` inside a single transaction. The same client is used for BEGIN,
 * the callback and COMMIT/ROLLBACK so a pooled client stays pinned. On any
 * thrown error the transaction is rolled back (best-effort) and rethrown.
 */
export async function withTransaction<T>(
  client: SqlClient,
  fn: (tx: SqlClient) => Promise<T>,
): Promise<T> {
  await client.query("BEGIN", []);
  try {
    const result = await fn(client);
    await client.query("COMMIT", []);
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK", []);
    } catch {
      // ignore rollback failure; original error is more useful
    }
    throw error;
  }
}