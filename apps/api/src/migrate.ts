import { openDatabase } from "@triage/db";

const url = process.env.DATABASE_MIGRATE_URL;
if (!url || !/^postgres(ql)?:\/\//.test(url)) throw Error("A PostgreSQL migration URL is required");
try {
  const db = await openDatabase(url, { migrate: true, migrateUrl: url });
  await db.close();
  console.log("Database migrations applied");
} catch {
  console.error("Database migration failed. Check connectivity, role grants and schema version.");
  process.exitCode = 1;
}
