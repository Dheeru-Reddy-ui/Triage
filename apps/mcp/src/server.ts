import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ApiError, Triage } from "@triage/sdk";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

export function createMcp(api: string, origin: string, send: typeof fetch = fetch) {
  const app = new Hono();
  const allowed = new URL(origin);
  app.use("/mcp", bodyLimit({ maxSize: 65536 }));
  app.post("/mcp", async (c) => {
    const from = c.req.header("origin");
    if (new URL(c.req.url).host !== allowed.host || (from && from !== allowed.origin))
      return c.json({ error: "Untrusted origin" }, 403);
    const header = c.req.header("authorization") ?? "";
    if (!/^Bearer trg_live_[A-Za-z0-9_-]+$/.test(header))
      return c.json({ error: "Bearer token required" }, 401, { "WWW-Authenticate": "Bearer" });
    const sdk = new Triage(api, header.slice(7), send);
    try {
      await sdk.request("me");
    } catch (e) {
      return c.json(
        { error: "Token validation failed" },
        e instanceof ApiError && e.status === 401 ? 401 : 503,
      );
    }
    const server = new McpServer({ name: "triage", version: "0.5.0" });
    async function output(call: Promise<unknown>) {
      try {
        return { content: [{ type: "text" as const, text: JSON.stringify(await call) }] };
      } catch (e) {
        return {
          isError: true,
          content: [
            { type: "text" as const, text: e instanceof ApiError ? e.message : "TRiage unavailable" },
          ],
        };
      }
    }
    const change = z.string().min(1).max(40),
      target = z.string().min(1).max(10);
    server.registerTool(
      "review_transport",
      { description: "Run and store a transport review", inputSchema: { change, target } },
      (p) => output(sdk.review(p.change, p.target)),
    );
    server.registerTool(
      "plan_release",
      {
        description: "Order a release without deployment",
        inputSchema: { bundle: z.array(change).min(1).max(100), target },
      },
      (p) => output(sdk.plan(p.bundle, p.target)),
    );
    server.registerTool(
      "explain_risk",
      { description: "Estimate change risk and drivers", inputSchema: { change, target } },
      (p) => output(sdk.risk(p.change, p.target)),
    );
    server.registerTool(
      "search_incidents",
      { description: "Search workspace incidents", inputSchema: { query: z.string().max(120) } },
      (p) => output(sdk.incidents(p.query)),
    );
    server.registerTool(
      "get_evidence",
      { description: "Read release evidence", inputSchema: { release: z.uuid() } },
      (p) => output(sdk.evidence(p.release)),
    );
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      await server.close();
    }
  });
  app.all("/mcp", (c) => c.body(null, 405, { allow: "POST" }));
  return app;
}
