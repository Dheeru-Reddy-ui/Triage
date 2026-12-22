import { randomBytes, randomUUID } from "node:crypto";
import { createRoute, z } from "@hono/zod-openapi";
import { blastRadius, planImportsAsync, simulateImportsAsync } from "@triage/core";
import { appendAudit, schema, withWorkspace } from "@triage/db";
import {
  actorOf,
  dispatchWebhooks,
  getReview,
  hookUrl,
  pinHost,
  requirePermission,
  ServiceError,
} from "@triage/services";
import { and, desc, eq, isNull } from "drizzle-orm";
import { streamSSE } from "hono/streaming";
import { mountConnectors } from "./connectors";
import type { LandscapeSource } from "./landscape";
import { type App, type Platform, principalOf } from "./platform";

import { json, ok } from "./responses";

const tags = ["developer"];
const id = z.object({ id: z.uuid() });
const target = z.string().min(1).max(10);
const items = z.array(z.string().min(1).max(40)).min(1).max(100);
const { webhooks, deliveries } = schema;
export function mountDeveloper(
  app: App,
  p: Platform,
  land: LandscapeSource,
  evals?: () => Record<string, unknown> | undefined,
) {
  const db = p.db;
  mountConnectors(app, p, land);
  async function prepare(sid: string, refs: string[]) {
    const idx = land.index();
    if (!idx.systems.has(sid) || refs.some((r) => !idx.transports.has(r)))
      throw new ServiceError(404, "Unknown system or change");
    await land.prepare(sid);
    return land.index();
  }
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/plans",
      tags,
      summary: "Plan a transport bundle",
      request: { body: { required: true, ...json(z.object({ target, bundle: items })) } },
      responses: ok,
    }),
    async (c) => {
      requirePermission(principalOf(c), "changes:read");
      const b = c.req.valid("json");
      return c.json({ ...(await planImportsAsync(await prepare(b.target, b.bundle), b)) }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/simulations",
      tags,
      summary: "Simulate an ordered import",
      request: { body: { required: true, ...json(z.object({ target, order: items })) } },
      responses: ok,
    }),
    async (c) => {
      requirePermission(principalOf(c), "changes:read");
      const b = c.req.valid("json");
      const idx = await prepare(b.target, b.order);
      return c.json(
        { ...(await simulateImportsAsync(idx.landscape, { order: b.order, systems: [b.target] })) },
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/objects/{name}/blast-radius",
      tags,
      summary: "Trace affected objects",
      request: { params: z.object({ name: z.string().max(200) }), query: z.object({ target }) },
      responses: ok,
    }),
    async (c) => {
      requirePermission(principalOf(c), "changes:read");
      const system = c.req.valid("query").target;
      const idx = await prepare(system, []);
      const key = c.req.valid("param").name;
      if (!idx.objects.has(key)) throw new ServiceError(404, "Unknown object");
      return c.json({ ...blastRadius(idx, { system, objects: [key] }) }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/reviews/{id}/events",
      tags,
      summary: "Replay the stored review result",
      request: { params: id },
      responses: {
        200: {
          description: "Terminal review event",
          content: { "text/event-stream": { schema: z.string() } },
        },
      },
    }),
    async (c) => {
      const a = principalOf(c);
      requirePermission(a, "reviews:read");
      const r = await getReview(db, a.workspace.id, c.req.valid("param").id);
      if (!r) throw new ServiceError(404, "Unknown review");
      return streamSSE(c, async (s) => {
        await s.writeSSE({ id: "0", event: "result", data: JSON.stringify({ ...r.result, id: r.id }) });
      });
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/evals/runs/{id}",
      tags,
      summary: "Read a published evaluation by run or commit",
      request: { params: z.object({ id: z.string().min(1).max(100) }) },
      responses: ok,
    }),
    async (c) => {
      requirePermission(principalOf(c), "evals:read");
      const report = evals?.();
      const key = c.req.valid("param").id;
      if (
        !report ||
        ![
          "latest",
          report.id,
          report.commit,
          report.runId,
          (report.provenance as { commit?: string } | undefined)?.commit,
        ].includes(key)
      )
        throw new ServiceError(404, "Unknown evaluation run");
      return c.json(report, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/webhooks",
      tags,
      summary: "Subscribe to completed reviews",
      request: { body: { required: true, ...json(z.object({ url: z.url().max(2048) })) } },
      responses: ok,
    }),
    async (c) => {
      const a = principalOf(c);
      requirePermission(a, "workspaces:manage");
      if (a.workspace.demo) throw new ServiceError(403, "Webhooks require a private workspace");
      if (!p.workflows) throw new ServiceError(503, "Configure a workflow engine");
      const url = hookUrl(c.req.valid("json").url);
      try {
        await pinHost(url.hostname);
      } catch {
        throw new ServiceError(400, "A public webhook hostname is required");
      }
      const ws = a.workspace.id,
        hookId = randomUUID(),
        secret = randomBytes(32).toString("base64url");
      const sealed = await p.vault.sealFor(ws, "webhook:" + hookId, secret);
      await withWorkspace(db, ws, async (tx) => {
        await tx.insert(webhooks).values({ workspaceId: ws, id: hookId, url: url.href, secret: sealed });
        // The path can hold a token, so the log names only the host.
        await appendAudit(tx, ws, {
          ...actorOf(a),
          action: "webhook.created",
          subjectType: "webhook",
          subjectId: hookId,
          data: { host: url.hostname },
        });
      });
      c.header("Cache-Control", "no-store");
      return c.json({ id: hookId, secret }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/webhooks/{id}",
      tags,
      summary: "Disable a webhook",
      request: { params: id },
      responses: ok,
    }),
    async (c) => {
      const a = principalOf(c);
      requirePermission(a, "workspaces:manage");
      const row = await withWorkspace(db, a.workspace.id, async (tx) => {
        const [hook] = await tx
          .update(webhooks)
          .set({ disabledAt: new Date() })
          .where(eq(webhooks.id, c.req.valid("param").id))
          .returning({ id: webhooks.id, url: webhooks.url });
        if (!hook) throw new ServiceError(404, "Unknown webhook");
        await appendAudit(tx, a.workspace.id, {
          ...actorOf(a),
          action: "webhook.disabled",
          subjectType: "webhook",
          subjectId: hook.id,
          data: { host: new URL(hook.url).hostname },
        });
        return { id: hook.id };
      });
      return c.json(row, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/webhooks/{id}/deliveries",
      tags,
      summary: "Latest delivery attempts",
      request: { params: id },
      responses: ok,
    }),
    async (c) => {
      const a = principalOf(c);
      requirePermission(a, "workspaces:manage");
      const rows = await withWorkspace(db, a.workspace.id, (tx) =>
        tx
          .select()
          .from(deliveries)
          .where(eq(deliveries.hookId, c.req.valid("param").id))
          .orderBy(desc(deliveries.createdAt))
          .limit(100),
      );
      return c.json(
        {
          items: rows.map((r) => ({
            ...r,
            createdAt: r.createdAt.toISOString(),
            updatedAt: r.updatedAt.toISOString(),
          })),
        },
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/webhooks/deliveries/{id}/replay",
      tags,
      summary: "Replay an event under a new delivery ID",
      request: { params: id },
      responses: ok,
    }),
    async (c) => {
      const a = principalOf(c);
      requirePermission(a, "workspaces:manage");
      if (!p.workflows) throw new ServiceError(503, "Workflows unavailable");
      const workspaceId = a.workspace.id;
      const created = await withWorkspace(db, workspaceId, async (tx) => {
        const [old] = await tx
          .select({ d: deliveries })
          .from(deliveries)
          .innerJoin(webhooks, eq(webhooks.id, deliveries.hookId))
          .where(and(eq(deliveries.id, c.req.valid("param").id), isNull(webhooks.disabledAt)));
        if (!old) throw new ServiceError(404, "Unknown delivery or disabled hook");
        const [row] = await tx
          .insert(deliveries)
          .values({ workspaceId, replayOf: old.d.id, hookId: old.d.hookId, payload: old.d.payload })
          .returning({ id: deliveries.id });
        await appendAudit(tx, workspaceId, {
          ...actorOf(a),
          action: "webhook.replayed",
          subjectType: "webhook",
          subjectId: old.d.hookId,
          data: { delivery: row!.id, replayOf: old.d.id },
        });
        return row!;
      });
      await dispatchWebhooks(db, workspaceId, p.workflows).catch(() => console.warn("Webhook replay queued"));
      return c.json(created, 200);
    },
  );
}
