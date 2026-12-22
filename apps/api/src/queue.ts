import { createRoute, z } from "@hono/zod-openapi";
import { review } from "@triage/ai";
import { isIntegrationChange } from "@triage/core";
import { type Db, schema, withWorkspace } from "@triage/db";
import {
  actorOf,
  dispatchWebhooks,
  requirePermission,
  saveReview,
  type WorkflowClient,
} from "@triage/services";
import { and, eq, isNull, lt, lte, sql } from "drizzle-orm";
import type { LandscapeSource } from "./landscape";
import { type App, type Platform, principalOf } from "./platform";
import { json } from "./responses";

const jobs = schema.reviewJobs;
const input = z
  .array(z.object({ change: z.string().min(1).max(128), target: z.string().min(1).max(64) }))
  .min(1)
  .max(100);
const error = json(z.object({ error: z.string() }));
const pending = (ws: string) => and(eq(jobs.workspaceId, ws), isNull(jobs.reviewId), lt(jobs.attempts, 3));

export function mountQueue(app: App, p: Platform, land: LandscapeSource) {
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/reviews/queue",
      summary: "Queue local transport checks without model calls",
      request: { body: { required: true, content: { "application/json": { schema: input } } } },
      responses: { 202: json(z.object({ ids: z.array(z.string()) })), 404: error, 429: error },
    }),
    async (c) => {
      const who = principalOf(c);
      requirePermission(who, "reviews:write");
      const ws = who.workspace.id;
      const batch = c.req.valid("json");
      const idx = land.index();
      for (const item of batch) {
        const change = idx.transports.get(item.change);
        if (!change || isIntegrationChange(change) || !idx.systems.has(item.target))
          return c.json({ error: "Expected a known ABAP transport and system" }, 404);
      }
      const { actorType, actorId } = actorOf(who);
      const ids = await withWorkspace(p.db, ws, async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"queue:" + ws},0))`);
        const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(jobs).where(pending(ws));
        if ((count?.n ?? 0) + batch.length > 1000) return null;
        const rows = await tx
          .insert(jobs)
          .values(batch.map((item) => ({ ...item, workspaceId: ws, actorType, actorId })))
          .returning({ id: jobs.id });
        return rows.map((r) => r.id);
      });
      if (!ids) return c.json({ error: "Workspace review queue full" }, 429);
      return c.json({ ids }, 202);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/reviews/queue/{id}",
      request: { params: z.object({ id: z.string().uuid() }) },
      responses: {
        200: json(
          z.object({ status: z.enum(["queued", "failed", "done"]), reviewId: z.string().nullable() }),
        ),
        404: error,
      },
    }),
    async (c) => {
      const who = principalOf(c);
      requirePermission(who, "reviews:read");
      const ws = who.workspace.id;
      const [job] = await withWorkspace(p.db, ws, (tx) =>
        tx
          .select()
          .from(jobs)
          .where(and(eq(jobs.workspaceId, ws), eq(jobs.id, c.req.valid("param").id))),
      );
      if (!job) return c.json({ error: "Unknown job" }, 404);
      return c.json(
        {
          status: job.reviewId
            ? ("done" as const)
            : job.attempts >= 3
              ? ("failed" as const)
              : ("queued" as const),
          reviewId: job.reviewId,
        },
        200,
      );
    },
  );
}

// No external calls inside the lock. The review, audit and acknowledgement commit together.
export async function consumeReview(db: Db, land: LandscapeSource, ws: string) {
  return withWorkspace(db, ws, async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(and(pending(ws), lte(jobs.availableAt, new Date())))
      .orderBy(jobs.availableAt, jobs.id)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!job) return false;
    const { change, target, actorId, actorType } = job;
    try {
      await tx.transaction(async (inner) => {
        await land.prepare(target);
        const result = await review({
          landscape: land.index(),
          request: { change, target },
          workspace: ws,
          mode: "local",
          noCache: true,
          offlineReason: "Queued deterministic review",
        });
        const reviewId = await saveReview(inner, ws, result, {
          actorId,
          actorType: actorType === "token" ? "token" : actorType === "demo" ? "demo" : "user",
          via: "api",
          mode: "local",
          keySource: "none",
        });
        await inner.update(jobs).set({ reviewId }).where(eq(jobs.id, job.id));
      });
    } catch {
      await tx
        .update(jobs)
        .set({ attempts: job.attempts + 1, availableAt: new Date(Date.now() + 5000 * 2 ** job.attempts) })
        .where(eq(jobs.id, job.id));
    }
    return true;
  });
}

/**
 * One pass over a workspace: its queued reviews, then the webhooks that any review stored, including
 * those from releases and the Bridge. One part failing doesn't hold up the other.
 */
export async function drainWorkspace(
  db: Db,
  land: LandscapeSource,
  ws: string,
  workflows: WorkflowClient,
  stopping = () => false,
): Promise<string[]> {
  const failed: string[] = [];
  try {
    for (let i = 0; i < 10 && !stopping(); i++) if (!(await consumeReview(db, land, ws))) break;
  } catch {
    failed.push("review queue");
  }
  try {
    if (!stopping()) await dispatchWebhooks(db, ws, workflows);
  } catch {
    failed.push("webhooks");
  }
  return failed;
}
