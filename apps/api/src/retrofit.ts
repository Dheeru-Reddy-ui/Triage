import { createRoute, z } from "@hono/zod-openapi";
import { type AiRouter, type RetrofitResolutionT, screen, wrapUntrusted } from "@triage/ai";
import { appendAudit, withWorkspace } from "@triage/db";
import type { LandscapeSource } from "@triage/ingest";
import {
  actorOf,
  kestrelRetrofit,
  mergeRetrofit,
  previewRetrofit,
  type RetrofitLine,
  requirePermission,
  reserveSharedAi,
  resolveRetrofit,
  retrofitQueue,
} from "@triage/services";
import { type App, type Platform, principalOf } from "./platform";

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const problem = z.object({ error: z.string(), code: z.string().optional() });
const errors = {
  400: json(problem, "Invalid request"),
  401: json(problem, "Sign in"),
  403: json(problem, "Forbidden"),
  404: json(problem, "Missing import"),
  409: json(problem, "Stale or unsafe merge"),
};
const token = z.string().regex(/^[a-f0-9]{64}$/);
const params = z.object({ id: token });
const choices = z.array(z.enum(["maintenance", "project", "both"])).max(20);
const item = z.object({
  id: token,
  change: z.string(),
  key: z.string(),
  stages: z.array(z.string()),
  revision: token,
  kind: z.enum(["auto", "semi", "manual", "merged"]),
  reason: z.string(),
  conflicts: z.int(),
  mergedAt: z.string().nullable(),
  canResolve: z.boolean(),
  needsSource: z.boolean(),
});
const text = z.string().nullable();
const detail = item.extend({ base: text, maintenance: text, project: text, candidate: text, choices });
const tags = ["retrofit"];

export function mountRetrofit(
  app: App,
  platform: Platform,
  land: LandscapeSource,
  shared?: AiRouter,
  guardUrl?: string,
) {
  let cached: RetrofitLine | undefined;
  const line = async () => {
    if (!cached) {
      const idx = land.index();
      const prod = idx.landscape.systems.find((s) => s.line === "N" && s.role === "PRD");
      if (prod) await land.prepare(prod.sid);
      cached = kestrelRetrofit(idx);
    }
    return cached;
  };
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/retrofit",
      tags,
      summary: "Maintenance imports and project merge status",
      responses: {
        200: json(
          z.object({ target: z.string(), items: z.array(item), canMerge: z.boolean() }),
          "Retrofit queue",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      return c.json(
        {
          ...(await retrofitQueue(platform.db, p.workspace.id, await line())),
          canMerge: p.permissions.has("changes:write"),
        },
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/retrofit/{id}",
      tags,
      summary: "Compare the base, maintenance and project versions",
      request: { params },
      responses: { 200: json(detail, "Checked preview"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      return c.json(
        await previewRetrofit(platform.db, p.workspace.id, await line(), c.req.valid("param").id),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/retrofit/{id}/suggest",
      tags,
      summary: "Suggest a checked conflict resolution",
      request: { params },
      responses: { 200: json(detail, "Checked suggestion or manual review"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:write");
      const ws = p.workspace;
      const id = c.req.valid("param").id;
      const result = await previewRetrofit(platform.db, ws.id, await line(), id, async (conflicts) => {
        const code = JSON.stringify(conflicts);
        if (
          conflicts.length > 20 ||
          code.length > 16000 ||
          (await screen(code, guardUrl ? { url: guardUrl } : {})).label === "injection"
        )
          return;
        const own = await platform.routers.get(ws.id);
        const router = own?.router ?? shared;
        if (!router) return;
        const reservation = own ? undefined : await reserveSharedAi(platform.db, ws);
        if (reservation && !reservation.ok) return;
        const response = await router.ask<RetrofitResolutionT>({
          prompt: "retrofit",
          vars: { code: wrapUntrusted("conflicts", code) },
          workspace: ws.id,
          mode: ws.dataMode,
          cacheParts: [ws.id, id],
        });
        const providers = response.trace
          .filter((e) => e.type === "egress")
          .map((e) => e.provider + "/" + e.model);
        if (!providers.length) await reservation?.release();
        // Only routing metadata belongs in the audit trail. The code stays in the snapshot.
        await withWorkspace(platform.db, ws.id, (tx) =>
          appendAudit(tx, ws.id, {
            ...actorOf(p),
            action: "retrofit.suggestion_requested",
            subjectType: "retrofit",
            subjectId: id,
            data: {
              providers,
              mode: ws.dataMode,
              promptHash: response.ok ? response.promptHash : null,
              model: response.ok ? response.provider + "/" + response.model : null,
              result: response.ok ? response.output.type : "unavailable",
            },
          }),
        );
        return response.ok && response.output.type === "merge" ? response.output.choices : undefined;
      });
      return c.json(result, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/retrofit/{id}/merge",
      tags,
      summary: "Recheck and accept the reviewed project revision",
      request: {
        params,
        body: {
          required: true,
          content: { "application/json": { schema: z.object({ revision: token, choices }).strict() } },
        },
      },
      responses: {
        200: json(z.object({ id: z.string(), mergedAt: z.string() }), "Accepted project revision"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:write");
      return c.json(
        await mergeRetrofit(
          platform.db,
          p.workspace.id,
          await line(),
          c.req.valid("param").id,
          actorOf(p),
          c.req.valid("json"),
        ),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/retrofit/{id}/resolve",
      tags,
      summary: "Record a change that was reconciled by hand",
      request: {
        params,
        body: {
          required: true,
          content: {
            "application/json": {
              schema: z.strictObject({
                revision: token,
                note: z.string().trim().min(10).max(500),
                source: z.string().max(200000).optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: json(z.object({ id: z.string(), mergedAt: z.string() }), "Recorded resolution"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:write");
      return c.json(
        await resolveRetrofit(
          platform.db,
          p.workspace.id,
          await line(),
          c.req.valid("param").id,
          actorOf(p),
          c.req.valid("json"),
        ),
        200,
      );
    },
  );
}
