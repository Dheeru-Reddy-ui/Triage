import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import pg from "pg";
import * as schema from "./schema/index";

export type Schema = typeof schema;
/** Either driver: PGlite in-process (tests, local dev) or node-postgres (Postgres 17). */
export type Db = PgDatabase<PgQueryResultHKT, Schema>;

export const APP_ROLE = "triage_app";
export const MIGRATIONS_DIR =
  process.env.TRIAGE_MIGRATIONS_DIR ?? fileURLToPath(new URL("../drizzle", import.meta.url));

export interface Database {
  db: Db;
  kind: "pglite" | "postgres";
  close(): Promise<void>;
  /** PGlite only: run `fn` as the session's superuser, then switch back to the app role. Tests use it. */
  asSuperuser?<T>(fn: (raw: PGlite) => Promise<T>): Promise<T>;
}

export interface OpenOptions {
  /** Migrate first. Development and tests do; production migrates as its own step (`pnpm db:migrate`). */
  migrate?: boolean;
  /** The URL to migrate with, when the app's own role can't create tables. */
  migrateUrl?: string;
  /** Postgres pool size. */
  max?: number;
}

// A superuser (local Postgres, PGlite) or the owner switches to the app role, so RLS holds in every
// setup. A session that already is the app role stays as it is.
const SWITCH_ROLE = `DO $$ BEGIN
  IF session_user <> '${APP_ROLE}' AND pg_has_role(session_user, '${APP_ROLE}', 'MEMBER') THEN
    SET ROLE ${APP_ROLE};
  END IF;
END $$`;

const PARTITIONED = ["usage_events", "audit_events"];

/**
 * Opens the database the URL names:
 * - `pglite:memory`: in-memory PGlite (tests);
 * - `pglite:<dir>`: PGlite on disk, in this process (local dev);
 * - `postgres://…`: a pool against Postgres.
 */
export async function openDatabase(url: string, opts: OpenOptions = {}): Promise<Database> {
  if (url.startsWith("pglite:")) return openPglite(url.slice("pglite:".length), opts);
  if (!/^postgres(ql)?:\/\//.test(url))
    throw new Error("DATABASE_URL must be pglite:<dir>, pglite:memory or postgres://…");
  if (opts.migrate) await migratePostgres(opts.migrateUrl ?? url);
  // `-c role=…` switches at connection start: a superuser or the owner becomes the app role, the app
  // role stays itself, and a role that may not switch fails to connect instead of running unchecked.
  const pool = new pg.Pool({ connectionString: url, max: opts.max ?? 10, options: `-c role=${APP_ROLE}` });
  // PGlite's socket server ignores startup options but shares one session among its clients, so one
  // switch holds for all of them. On Postgres this is a no-op. assertAppRole checks either way.
  await pool.query(SWITCH_ROLE);
  const db = drizzlePg(pool, { schema }) as unknown as Db;
  await assertAppRole(db);
  return { db, kind: "postgres", close: () => pool.end() };
}

/** The workspace root (where pnpm-workspace.yaml is): relative `pglite:` paths start there, whatever the cwd. */
export function workspaceRoot(start = process.cwd()): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const up = dirname(dir);
    if (up === dir) return resolve(start);
    dir = up;
  }
}

async function openPglite(where: string, opts: OpenOptions): Promise<Database> {
  const client =
    where === "memory" || where === "" ? new PGlite() : new PGlite(resolve(workspaceRoot(), where));
  await client.waitReady;
  const db = drizzlePglite(client, { schema }) as unknown as Db;
  await client.exec("RESET ROLE");
  if (opts.migrate !== false) {
    await migratePglite(drizzlePglite(client), { migrationsFolder: MIGRATIONS_DIR });
    for (const t of PARTITIONED) await client.query(`SELECT triage_ensure_partitions('${t}')`);
  }
  await client.exec(SWITCH_ROLE);
  await assertAppRole(db);
  return {
    db,
    kind: "pglite",
    close: () => client.close(),
    async asSuperuser(fn) {
      await client.exec("RESET ROLE");
      try {
        return await fn(client);
      } finally {
        await client.exec(SWITCH_ROLE);
      }
    },
  };
}

async function migratePostgres(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("RESET ROLE");
    await migratePg(drizzlePg(client), { migrationsFolder: MIGRATIONS_DIR });
    for (const t of PARTITIONED) await client.query(`SELECT triage_ensure_partitions('${t}')`);
  } finally {
    await client.end();
  }
}

/**
 * Refuses to run as a role that RLS can't hold: a superuser, a role with BYPASSRLS, or the owner of a
 * tenant table (ADR-005).
 */
export async function assertAppRole(db: Db): Promise<void> {
  const rows = (await db.execute(sql`
    SELECT current_user AS role, r.rolsuper AS super, r.rolbypassrls AS bypass,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relowner = r.oid) AS owned
    FROM pg_roles r WHERE r.rolname = current_user`)) as unknown as { rows?: Row[] } | Row[];
  const row = (Array.isArray(rows) ? rows : (rows.rows ?? []))[0];
  if (!row) throw new Error("can't read the database role");
  if (row.super || row.bypass || row.owned > 0)
    throw new Error(
      `the app must not connect as ${row.role}: ${row.super ? "a superuser" : row.bypass ? "a role with BYPASSRLS" : `the owner of ${row.owned} tables`} isn't held by row-level security (ADR-005)`,
    );
}

interface Row {
  role: string;
  super: boolean;
  bypass: boolean;
  owned: number;
}

/** Keeps partitions ahead of time: run daily (a Temporal schedule from P8, and at API start). */
export async function ensurePartitions(db: Db, ahead = 3): Promise<number> {
  let made = 0;
  for (const t of PARTITIONED) {
    const r = (await db.execute(
      sql`SELECT triage_ensure_partitions(${t}::regclass, ${ahead}) AS made`,
    )) as unknown as { rows?: Array<{ made: number }> } | Array<{ made: number }>;
    made += Number((Array.isArray(r) ? r : (r.rows ?? []))[0]?.made ?? 0);
  }
  return made;
}
