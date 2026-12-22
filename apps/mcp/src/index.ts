import { serve } from "@hono/node-server";
import { createMcp } from "./server.js";

const port = Number(process.env.MCP_PORT ?? process.env.PORT ?? 8041);
const app = createMcp(
  process.env.TRIAGE_API_URL ?? "http://localhost:8040",
  process.env.MCP_ORIGIN ?? "http://127.0.0.1:" + port,
);
serve({ fetch: app.fetch, hostname: process.env.HOST ?? "127.0.0.1", port });
