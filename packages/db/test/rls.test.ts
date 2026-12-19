import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appendAudit,
  assertAppRole,
  type Db,
  ensurePartitions,
  rowsOf,
  verifyAudit,
  withCopilot,
  withWorkspace,
} from "../src/index";
import {
  agentSteps,
  apiTokens,
  auditEvents,
  citations,
  findings,
  organizations,
  providerKeys,
  quotas,
  reviews,
  usageEvents,
  workspaceKeys,
  workspaces,
} from "../src/schema/index";
import { createTestDatabase } from "../src/testing";

/** Drizzle wraps driver errors ("Failed query: …"); the database's own message is the cause. */
async function dbError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as Error & { cause?: Error };
    return `${err.message} | ${err.cause?.message ?? ""}`;
  }
  return "no error";
}

type TestDb = Awaited<ReturnType<typeof createTestDatabase>>;
let t: TestDb;
let db: Db;
const ws = { a: "", b: "" };

/** One row in every tenant table for a workspace. */
async function seed(workspaceId: string, tag: string) {
  await withWorkspace(db, workspaceId, async (tx) => {
    await tx
      .insert(apiTokens)
      .values({ workspaceId, name: tag, prefix: "trg_live_x", hash: `h-${tag}`, scopes: ["reviews:read"] });
    await tx.insert(workspaceKeys).values({ workspaceId, wrapped: Buffer.from(tag) });
    await tx
      .insert(providerKeys)
      .values({ workspaceId, provider: "groq", sealed: Buffer.from(tag), last4: "0000" });
    await tx.insert(quotas).values({ workspaceId, kind: "ai_review", dailyLimit: 5 });
    const [r] = await tx
      .insert(reviews)
      .values({
        workspaceId,
        target: { kind: "transport", id: tag },
        decision: "BLOCK",
        via: "api",
        actorType: "token",
        result: {},
      })
      .returning();
    const [f] = await tx
      .insert(findings)
      .values({
        workspaceId,
        reviewId: r!.id,
        check: "syntax",
        severity: "BLOCKER",
        source: "rule",
        message: tag,
      })
      .returning();
    await tx
      .insert(agentSteps)
      .values({ workspaceId, reviewId: r!.id, step: 1, tool: "read_object", ok: true });
    await tx.insert(citations).values({ workspaceId, findingId: f!.id, ref: "CLAS:ZCL_X:14", held: true });
    await tx.insert(usageEvents).values({ workspaceId, kind: "review", keySource: "none" });
    await appendAudit(tx, workspaceId, { actorType: "system", action: "seed", data: { tag } });
  });
}

const TENANT_TABLES = {
  apiTokens,
  workspaceKeys,
  providerKeys,
  quotas,
  reviews,
  findings,
  agentSteps,
  citations,
  usageEvents,
  auditEvents,
};

async function counts(workspaceId: string) {
  return withWorkspace(db, workspaceId, async (tx) => {
    const out: Record<string, number> = {};
    for (const [name, table] of Object.entries(TENANT_TABLES))
      out[name] = (await tx.select({ n: sql<number>`count(*)::int` }).from(table))[0]!.n;
    return out;
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  for (const key of ["a", "b"] as const) {
    const [org] = await db
      .insert(organizations)
      .values({ name: `Org ${key}`, slug: `org-${key}` })
      .returning();
    const [w] = await db
      .insert(workspaces)
      .values({ organizationId: org!.id, name: `W ${key}`, slug: "main" })
      .returning();
    ws[key] = w!.id;
    await seed(w!.id, key);
  }
}, 60_000);
afterAll(() => t?.close());

describe("row-level security (ADR-005, plan P6)", () => {
  it("a forged workspace id returns 0 rows from every tenant table", async () => {
    const forged = randomUUID();
    const c = await counts(forged);
    expect(Object.values(c).every((n) => n === 0)).toBe(true);
    expect(Object.keys(c)).toHaveLength(Object.keys(TENANT_TABLES).length);
  });

  it("a workspace sees exactly its own rows, even when it asks for another's", async () => {
    expect(Object.values(await counts(ws.a)).every((n) => n === 1)).toBe(true);
    await withWorkspace(db, ws.a, async (tx) => {
      expect(await tx.select().from(reviews).where(eq(reviews.workspaceId, ws.b))).toHaveLength(0);
      const joined = await tx.select().from(findings).innerJoin(reviews, eq(findings.reviewId, reviews.id));
      expect(joined.map((j) => j.findings.message)).toEqual(["a"]);
    });
  });

  it("outside a workspace transaction, tenant tables are empty, and nothing leaks after one", async () => {
    await withWorkspace(db, ws.a, (tx) => tx.select().from(reviews));
    for (const table of Object.values(TENANT_TABLES)) expect(await db.select().from(table)).toHaveLength(0);
  });

  it("writing into another workspace is rejected; updating or deleting its rows touches nothing", async () => {
    const insert = withWorkspace(db, ws.a, (tx) =>
      tx
        .insert(apiTokens)
        .values({ workspaceId: ws.b, name: "x", prefix: "p", hash: "h-forged", scopes: [] }),
    );
    expect(await dbError(insert)).toMatch(/row-level security/);
    await withWorkspace(db, ws.a, async (tx) => {
      const updated = await tx
        .update(apiTokens)
        .set({ name: "hijacked" })
        .where(eq(apiTokens.workspaceId, ws.b))
        .returning();
      const deleted = await tx.delete(reviews).where(eq(reviews.workspaceId, ws.b)).returning();
      expect([updated.length, deleted.length]).toEqual([0, 0]);
    });
    // Moving one's own row into another workspace is a write into it, too.
    const move = withWorkspace(db, ws.a, (tx) =>
      tx.update(quotas).set({ workspaceId: ws.b }).where(eq(quotas.workspaceId, ws.a)),
    );
    expect(await dbError(move)).toMatch(/row-level security/);
    expect((await counts(ws.b)).apiTokens).toBe(1);
    expect((await counts(ws.b)).reviews).toBe(1);
  });

  it("every table with workspace_id, partitions included, has RLS enabled, forced and the tenant policy", async () => {
    const tables = await t.asSuperuser(
      async (raw) =>
        (
          await raw.query<{ name: string; rls: boolean; forced: boolean; policy: boolean }>(`
          SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
            EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS policy
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped)
          ORDER BY 1`)
        ).rows,
    );
    expect(tables.length).toBeGreaterThanOrEqual(11 + 8);
    expect(tables.filter((x) => !(x.rls && x.forced && x.policy)).map((x) => x.name)).toEqual([]);
  });

  it("the app role isn't a superuser, can't bypass RLS and owns no table; a superuser is refused", async () => {
    await expect(assertAppRole(db)).resolves.toBeUndefined();
    await expect(t.asSuperuser(() => assertAppRole(db))).rejects.toThrow(/a superuser/);
  });
});

describe("partitions (plan P6)", () => {
  it("both event tables have this month and the next three, and ensuring again adds none", async () => {
    const parts = await t.asSuperuser(
      async (raw) =>
        (
          await raw.query<{ parent: string; n: number }>(`
          SELECT p.relname AS parent, count(*)::int AS n FROM pg_inherits i
          JOIN pg_class p ON p.oid = i.inhparent JOIN pg_class c ON c.oid = i.inhrelid
          WHERE p.relname IN ('usage_events', 'audit_events') GROUP BY 1 ORDER BY 1`)
        ).rows,
    );
    expect(parts).toEqual([
      { parent: "audit_events", n: 4 },
      { parent: "usage_events", n: 4 },
    ]);
    expect(await ensurePartitions(db)).toBe(0);
  });

  it("only the two partitioned tables can be extended through the function", async () => {
    await expect(db.execute(sql`SELECT triage_ensure_partitions('reviews'::regclass)`)).rejects.toThrow();
  });
});

describe("audit chain (ADR-007)", () => {
  it("appends link up and verify; editing a row breaks verification at that row", async () => {
    await withWorkspace(db, ws.a, async (tx) => {
      await appendAudit(tx, ws.a, {
        actorType: "user",
        actorId: "u1",
        action: "token.create",
        subjectType: "token",
        subjectId: "t1",
      });
      await appendAudit(tx, ws.a, {
        actorType: "user",
        actorId: "u1",
        action: "token.revoke",
        data: { reason: "rotated" },
      });
    });
    const ok = await withWorkspace(db, ws.a, (tx) => verifyAudit(tx, ws.a));
    expect(ok).toMatchObject({ ok: true, events: 3 });

    await t.asSuperuser((raw) =>
      raw.query(
        `UPDATE audit_events SET data = '{"reason":"nothing to see"}' WHERE workspace_id = $1 AND seq = 3`,
        [ws.a],
      ),
    );
    const broken = await withWorkspace(db, ws.a, (tx) => verifyAudit(tx, ws.a));
    expect(broken).toMatchObject({ ok: false, brokenAt: 3, reason: "event changed after it was written" });
    // Workspace B's chain is its own and still holds.
    expect(await withWorkspace(db, ws.b, (tx) => verifyAudit(tx, ws.b))).toMatchObject({
      ok: true,
      events: 1,
    });
  });

  it("the app role can't update or delete audit events", async () => {
    const update = withWorkspace(db, ws.b, (tx) =>
      tx.update(auditEvents).set({ action: "x" }).where(eq(auditEvents.workspaceId, ws.b)),
    );
    const remove = withWorkspace(db, ws.b, (tx) =>
      tx.delete(auditEvents).where(eq(auditEvents.workspaceId, ws.b)),
    );
    expect(await dbError(update)).toMatch(/permission denied/);
    expect(await dbError(remove)).toMatch(/permission denied/);
  });
});

describe("the audit copilot's role (ADR-026)", () => {
  const ask = (workspaceId: string, query: string) =>
    withCopilot(db, workspaceId, async (tx) =>
      rowsOf<Record<string, unknown>>(await tx.execute(sql.raw(query))),
    );

  it("reads its own workspace through the copilot views, and nothing of another's", async () => {
    const reviewsA = await ask(ws.a, "SELECT change, decision FROM copilot_reviews");
    expect(reviewsA).toEqual([{ change: "a", decision: "BLOCK" }]);
    const log = await ask(ws.b, "SELECT action, data FROM copilot_audit_log ORDER BY seq");
    expect(log.map((r) => (r.data as { tag?: string }).tag).filter(Boolean)).toEqual(["b"]);
    expect(await ask(randomUUID(), "SELECT count(*)::int AS n FROM copilot_audit_log")).toEqual([{ n: 0 }]);
  });

  it("can't read the tables outside its views: tokens, keys, workspaces", async () => {
    for (const table of ["api_tokens", "provider_keys", "workspace_keys", "workspaces", "users"])
      expect(await dbError(ask(ws.a, `SELECT * FROM ${table}`))).toMatch(/permission denied/);
  });

  it("can't write, not even to the tables it reads", async () => {
    expect(await dbError(ask(ws.a, "UPDATE reviews SET decision = 'PASS'"))).toMatch(/read-only transaction/);
    expect(await dbError(ask(ws.a, "DELETE FROM releases"))).toMatch(/read-only transaction/);
    const [{ n }] = (await withWorkspace(db, ws.a, async (tx) =>
      rowsOf<{ n: number }>(
        await tx.execute(sql`SELECT count(*)::int AS n FROM reviews WHERE decision = 'BLOCK'`),
      ),
    )) as [{ n: number }];
    expect(n).toBe(1);
  });
});

describe("deleting a workspace", () => {
  it("removes its rows from every tenant table, partitions included, and nothing of the other's", async () => {
    const [org] = await db.insert(organizations).values({ name: "Org c", slug: "org-c" }).returning();
    const [w] = await db
      .insert(workspaces)
      .values({ organizationId: org!.id, name: "W c", slug: "main" })
      .returning();
    await seed(w!.id, "c");
    await db.delete(workspaces).where(eq(workspaces.id, w!.id));
    const left = await t.asSuperuser(async (raw) =>
      rowsOf<{ n: number }>(
        await raw.query(
          `SELECT (SELECT count(*) FROM api_tokens WHERE workspace_id = $1) + (SELECT count(*) FROM usage_events WHERE workspace_id = $1)
            + (SELECT count(*) FROM audit_events WHERE workspace_id = $1) + (SELECT count(*) FROM citations WHERE workspace_id = $1) AS n`,
          [w!.id],
        ),
      ),
    );
    expect(Number(left[0]!.n)).toBe(0);
    expect((await counts(ws.b)).reviews).toBe(1);
  });
});
