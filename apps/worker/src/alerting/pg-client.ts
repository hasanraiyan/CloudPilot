/**
 * CloudPilot — PostgreSQL SqlClient/TransactionRunner adapters (Phase 5.9.7.B.1)
 *
 * Backs the alert scheduler's `SqlClient` with a `pg` pool. Single statements
 * use the pool; `TransactionRunner.run` checks out one dedicated client and pins
 * BEGIN/COMMIT/ROLLBACK to it so a transaction stays on one session. All timing
 * is delegated to PostgreSQL `now()` inside the SQL itself.
 */

import pg from "pg";
import type { SqlClient, SqlResult, SqlRow, TransactionRunner } from "./db.js";

export function createAlertPool(connectionString: string): pg.Pool {
  return new pg.Pool({
    connectionString,
    max: 4,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    idle_in_transaction_session_timeout: 5_000,
  });
}

function toResult(result: pg.QueryResult): SqlResult {
  return { rows: result.rows as SqlRow[], rowCount: result.rowCount };
}

export class PgSqlClient implements SqlClient {
  constructor(private readonly pool: pg.Pool) {}
  async query(text: string, params: readonly unknown[]): Promise<SqlResult> {
    return toResult(await this.pool.query(text, params as unknown[]));
  }
}

export class PgTransactionRunner implements TransactionRunner {
  constructor(private readonly pool: pg.Pool) {}
  async run<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const session: SqlClient = {
      query: async (text, params) => toResult(await client.query(text, params as unknown[])),
    };
    try {
      await client.query("BEGIN");
      const result = await fn(session);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    } finally {
      client.release();
    }
  }
}
