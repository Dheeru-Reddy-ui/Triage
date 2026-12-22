import { z } from "@hono/zod-openapi";
export const json = <T extends z.ZodType>(schema: T, description = "Result") => ({
  description,
  content: { "application/json": { schema } },
});
export const ok = { 200: json(z.record(z.string(), z.unknown())) };
