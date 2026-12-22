import { type Db, schema, withWorkspace } from "@triage/db";
import { and, count, eq, gte, inArray, ne } from "drizzle-orm";
import type { App } from "./platform";

let exhausted = 0;
export function quotaExhausted() {
  exhausted++;
}

export function monitor(app: App, db: Db) {
  let total = 0,
    errors = 0;
  app.use("*", async (c, next) => {
    await next();
    if (c.req.path.startsWith("/v1/") || c.req.path.startsWith("/api/auth/")) {
      total++;
      if (c.res.status >= 500) errors++;
    }
  });
  app.get("/readyz", async (c) => {
    try {
      await db.select({ id: schema.reviewJobs.id }).from(schema.reviewJobs).limit(0);
      return c.json({ ready: true });
    } catch {
      return c.json({ ready: false }, 503);
    }
  });
  let snapshot: Promise<number> | undefined;
  let until = 0;
  // Runs that failed in the last hour, so the alert clears once they stop. Webhook deliveries are left
  // out: they fail when a customer's endpoint is down, and their own log shows it.
  async function failures() {
    let sum = 0;
    const since = new Date(Date.now() - 3_600_000);
    const t = schema.workflowRuns;
    for (const ws of await db.select({ id: schema.workspaces.id }).from(schema.workspaces)) {
      const [row] = await withWorkspace(db, ws.id, (tx) =>
        tx
          .select({ n: count() })
          .from(t)
          .where(
            and(
              eq(t.workspaceId, ws.id),
              inArray(t.status, ["failed", "stuck"]),
              ne(t.type, "webhook"),
              gte(t.updatedAt, since),
            ),
          ),
      );
      sum += row?.n ?? 0;
    }
    return sum;
  }
  // Only the internal Service exposes this path. Never emit tenant or request labels.
  app.get("/metrics", async (c) => {
    if (!snapshot || Date.now() >= until) {
      until = Date.now() + 30000;
      snapshot = failures().catch((err) => {
        snapshot = undefined;
        throw err;
      });
    }
    const failed = await snapshot;
    return c.body(
      [
        "# TYPE triage_requests_total counter",
        "triage_requests_total " + total,
        "# TYPE triage_errors_total counter",
        "triage_errors_total " + errors,
        "# TYPE triage_quota_exhausted_total counter",
        "triage_quota_exhausted_total " + exhausted,
        "# TYPE triage_failed_workflows gauge",
        "triage_failed_workflows " + failed,
        "",
      ].join("\n"),
      200,
      { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" },
    );
  });
}
