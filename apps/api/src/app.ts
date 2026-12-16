import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { mountReviews, type ReviewDeps } from "./reviews";

/**
 * The public API (/v1, OpenAPI 3.1 generated from zod): health, service metadata, the OpenAPI
 * document and, from P4, reviews. Later phases mount plans, releases and the rest.
 */

export const API_VERSION = "0.1.0";

const Health = z
  .object({
    status: z.literal("ok"),
    service: z.literal("api"),
    time: z.string().openapi({ example: "2026-12-15T10:00:00.000Z" }),
  })
  .openapi("Health");

const EvalReport = z.record(z.string(), z.unknown()).openapi("EvalReport", {
  description: "evals/published/latest.json: metrics, leaderboard, failures (plan E.6)",
});

const Meta = z
  .object({
    name: z.literal("TRiage"),
    version: z.string(),
    aiMode: z.enum(["auto", "offline", "replay", "record"]),
    docs: z.string(),
  })
  .openapi("Meta");

export interface AppOptions {
  aiMode?: "auto" | "offline" | "replay" | "record";
  /** Mounts /v1/changes and /v1/reviews (P4). */
  reviews?: ReviewDeps | undefined;
  /** Mounts /v1/evals/latest (P5): the latest published eval report, read on every request. */
  evals?: (() => Record<string, unknown> | undefined) | undefined;
}

export function createApp(options: AppOptions = {}) {
  const app = new OpenAPIHono();

  app.openapi(
    createRoute({
      method: "get",
      path: "/healthz",
      tags: ["system"],
      summary: "Liveness check",
      responses: {
        200: { description: "The API process is up", content: { "application/json": { schema: Health } } },
      },
    }),
    (c) => c.json({ status: "ok" as const, service: "api" as const, time: new Date().toISOString() }, 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/meta",
      tags: ["system"],
      summary: "Service name, version and AI mode",
      responses: {
        200: { description: "Service metadata", content: { "application/json": { schema: Meta } } },
      },
    }),
    (c) =>
      c.json(
        {
          name: "TRiage" as const,
          version: API_VERSION,
          aiMode: options.aiMode ?? "auto",
          docs: "/openapi.json",
        },
        200,
      ),
  );

  if (options.reviews) mountReviews(app, options.reviews);

  const evals = options.evals;
  if (evals)
    app.openapi(
      createRoute({
        method: "get",
        path: "/v1/evals/latest",
        tags: ["evals"],
        summary: "The latest published eval report",
        responses: {
          200: { description: "The report", content: { "application/json": { schema: EvalReport } } },
          404: {
            description: "Nothing published yet",
            content: { "application/json": { schema: z.object({ error: z.string() }) } },
          },
        },
      }),
      (c) => {
        const report = evals();
        return report ? c.json(report, 200) : c.json({ error: "no eval report published yet" }, 404);
      },
    );

  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "TRiage API",
      version: API_VERSION,
      description:
        "The agentic release gate for SAP. Deterministic checks decide; AI findings need verified citations.",
    },
  });

  return app;
}
