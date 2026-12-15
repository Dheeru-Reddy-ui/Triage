import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

/**
 * The public API (/v1, OpenAPI 3.1 generated from zod). P0 ships the walking skeleton: health,
 * service metadata and the OpenAPI document. Later phases mount reviews, plans, releases and the rest.
 */

export const API_VERSION = "0.1.0";

const Health = z
  .object({
    status: z.literal("ok"),
    service: z.literal("api"),
    time: z.string().openapi({ example: "2026-12-15T10:00:00.000Z" }),
  })
  .openapi("Health");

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
