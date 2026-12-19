import { sql } from "drizzle-orm";
import type { Db } from "./client";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs `fn` in a transaction scoped to one workspace: `set_config(..., true)` is SET LOCAL, so the
 * setting ends with the transaction and never reaches the next user of a pooled connection
 * (ADR-005, plan H.2). Every read and write of tenant data goes through here.
 */
export async function withWorkspace<T>(db: Db, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID.test(workspaceId)) throw new TypeError("not a workspace id");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.workspace_id', ${workspaceId}, true)`);
    return fn(tx);
  });
}

/** The role the audit copilot's queries run as (migration 0005, ADR-026). */
export const COPILOT_ROLE = "triage_copilot";

/**
 * Runs `fn` in a read-only transaction scoped to one workspace, as the copilot's role: it can read
 * the `copilot_*` views and nothing else, sees only this workspace's rows (RLS), and can't write. A
 * query that runs longer than `timeoutMs` is cancelled.
 */
export async function withCopilot<T>(
  db: Db,
  workspaceId: string,
  fn: (tx: Tx) => Promise<T>,
  timeoutMs = 5_000,
): Promise<T> {
  if (!UUID.test(workspaceId)) throw new TypeError("not a workspace id");
  const ms = Math.max(100, Math.min(60_000, Math.floor(timeoutMs)));
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    await tx.execute(sql`SELECT set_config('app.workspace_id', ${workspaceId}, true)`);
    await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${ms}`));
    await tx.execute(sql.raw(`SET LOCAL ROLE ${COPILOT_ROLE}`));
    return fn(tx);
  });
}

/** Rows of a raw `execute`, whichever driver ran it. */
export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}
