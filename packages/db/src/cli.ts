/**
 * pnpm db:migrate   migrates DATABASE_MIGRATE_URL (or DATABASE_URL); production runs it as its own step
 * pnpm db:dev       PGlite on the Postgres wire protocol (127.0.0.1:5440) for psql and other tools.
 *                   It multiplexes up to 10 connections onto PGlite's one session and runs one
 *                   transaction at a time. The API's default `pglite:./data/pglite` opens the same
 *                   data directory in-process instead: use one or the other, not both at once.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { loadDotEnv } from "@triage/config";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { MIGRATIONS_DIR, openDatabase } from "./client";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
loadDotEnv();
const [command] = process.argv.slice(2);

if (command === "migrate") {
  const url = process.env.DATABASE_MIGRATE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("set DATABASE_URL (or DATABASE_MIGRATE_URL)");
  const d = await openDatabase(url, { migrate: true, migrateUrl: url });
  await d.close();
  console.log("migrated");
} else if (command === "serve") {
  const dir = join(root, "data", "pglite");
  mkdirSync(dir, { recursive: true });
  const db = await PGlite.create(dir);
  await migrate(drizzle(db), { migrationsFolder: MIGRATIONS_DIR });
  for (const t of ["usage_events", "audit_events"]) await db.query(`SELECT triage_ensure_partitions('${t}')`);
  const port = Number(process.env.DB_PORT ?? 5440);
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 10 });
  await server.start();
  console.log(`PGlite (${dir}) on postgres://127.0.0.1:${port}/postgres, migrated`);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, async () => {
      await server.stop();
      await db.close();
      process.exit(0);
    });
} else {
  console.error("usage: tsx src/cli.ts migrate | serve");
  process.exit(2);
}
