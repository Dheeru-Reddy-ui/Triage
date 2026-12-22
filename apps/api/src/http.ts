import { createHash } from "node:crypto";
import { schema, withWorkspace } from "@triage/db";
import { actorOf } from "@triage/services";
import { and, eq, lt } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import { etag } from "hono/etag";
import { type App, type Platform, principalOf } from "./platform";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const keys = schema.apiKeysUsed;
export function mountHttp(app: App, platform: Platform) {
  const tag = etag();
  app.use("/v1/*", async (c, next) => {
    if (c.req.method === "GET" && !/\/(events|stream|bundle)$|\/files\//.test(c.req.path)) {
      c.header("cache-control", "private, no-cache");
      return tag(c, next);
    }
    return next();
  });
  const cap = bodyLimit({ maxSize: 1048576 });
  app.use("/v1/*", async (c, next) => {
    const raw = c.req.header("idempotency-key");
    const p = principalOf(c);
    if (!raw || !p?.workspace || c.req.method !== "POST") return next();
    if (
      !/^[!-~]{1,128}$/.test(raw) ||
      !/^\/v1\/(reviews|releases|plans|simulations|changes|webhooks|signals|policies|retrofit|test-evidence)(\/|$)/.test(
        c.req.path,
      )
    )
      return c.json({ error: "Invalid or unsupported idempotency key" }, 400);
    return cap(c, async () => {
      const ws = p.workspace!.id;
      const key = hash(JSON.stringify([actorOf(p), [...p.permissions].sort(), raw]));
      const digest = hash(c.req.url + "\n" + (await c.req.raw.clone().text()));
      const created = await withWorkspace(platform.db, ws, async (tx) => {
        const match = and(eq(keys.workspaceId, ws), eq(keys.key, key));
        await tx.delete(keys).where(and(match, lt(keys.createdAt, new Date(Date.now() - 86400000))));
        const [row] = await tx
          .insert(keys)
          .values({ workspaceId: ws, key, digest })
          .onConflictDoNothing()
          .returning();
        if (row) return { row, first: true };
        const [old] = await tx.select().from(keys).where(match);
        return { row: old, first: false };
      });
      const row = created.row;
      if (!created.first || !row) {
        if (!row?.response || row.digest !== digest) {
          c.res = c.json({ error: "Request in progress or key reused with different input" }, 409);
          return;
        }
        const data = await platform.vault.openFor(ws, "request:" + row.id, row.response);
        c.res = new Response(data || null, {
          status: row.status ?? 200,
          headers: {
            "content-type": "application/json",
            "idempotency-replayed": "true",
            "cache-control": "no-store",
          },
        });
        return;
      }
      await next();
      if (c.res.status >= 500) return;
      if (!c.res.ok) {
        await withWorkspace(platform.db, ws, (tx) => tx.delete(keys).where(eq(keys.id, row.id)));
        return;
      }
      const sealed = await platform.vault.sealFor(ws, "request:" + row.id, await c.res.clone().text());
      await withWorkspace(platform.db, ws, (tx) =>
        tx.update(keys).set({ response: sealed, status: c.res.status }).where(eq(keys.id, row.id)),
      );
    });
  });
}
