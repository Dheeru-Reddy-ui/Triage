import { type Database, openDatabase } from "./client";

/** A migrated in-memory database whose connection runs as the app role, as in production. */
export async function createTestDatabase(): Promise<
  Database & { asSuperuser: NonNullable<Database["asSuperuser"]> }
> {
  const d = await openDatabase("pglite:memory", { migrate: true });
  if (!d.asSuperuser) throw new Error("test databases are PGlite");
  return d as Database & { asSuperuser: NonNullable<Database["asSuperuser"]> };
}
