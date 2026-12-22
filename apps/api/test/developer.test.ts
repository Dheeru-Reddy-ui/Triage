import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type ServerType, serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { LandscapeIndex, sourceOf } from "@triage/core";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { hookUrl, publicAddress, webhookActivity } from "@triage/services";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Triage } from "../../../packages/sdk/dist/index.js";
import { createMcp } from "../../mcp/dist/server.js";
import { gitBlob } from "../src/github";
import { type Harness, harness, type Session } from "./helpers";

let h: Harness, user: Session, token: string, ws: string, server: ServerType, base: string;
const env: Record<string, string> = {
  GITHUB_WEBHOOK_SECRET: "test-hook",
  GITHUB_TRIAGE_TARGET: "K4P",
  GITHUB_REPOSITORY: "test/abap",
  GITHUB_INSTALLATION_ID: "123",
};
const check = vi.fn(async () => {}),
  comment = vi.fn(async () => {});
const change = "K4DK900231",
  target = "K4P";
const starts: string[] = [];
const demo = new LandscapeIndex(demoLandscape());
const key = "PROG:ZR_SD_PRICING";
const source = sourceOf(demo.version(key, demo.transports.get(change)?.items.find((i) => i.key === key)?.v))!;
beforeAll(async () => {
  h = await harness(
    { reviews: { landscape: () => demoLandscape() } },
    {
      platform: {
        env,
        github: async () => ({
          files: async () => [
            { filename: "src/zr_sd_pricing.prog.abap", sha: gitBlob(source), status: "modified" },
          ],
          check,
          comment,
        }),
        workflows: {
          start: async (ref) => {
            starts.push(ref.id);
            return true;
          },
          signal: async () => {},
        },
      },
    },
  );
  user = await h.t.signUp("developer@triage.test");
  ws = (await h.t.createOrg(user, "Platform")).workspaceId;
  token = await h.token(ws, user.userId, ["changes:read", "reviews:write", "reviews:read", "changes:write"]);
  env.GITHUB_TRIAGE_TOKEN = token;
  server = serve({ fetch: h.app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
}, 90000);
afterAll(async () => {
  server?.close();
  await h?.t.close();
});
it("runs the hero through the SDK, retries once and detects key conflicts", async () => {
  const sdk = new Triage(base, token);
  const r = await sdk.review(change, target, "sdk-1");
  expect(r.decision).toBe("BLOCK");
  expect((await sdk.review(change, target, "sdk-1")).id).toBe(r.id);
  await expect(sdk.review("K4DK900224", target, "sdk-1")).rejects.toMatchObject({ status: 409 });
  const replay = await h.req("GET", "/v1/reviews/" + r.id + "/events", { as: token });
  expect(await replay.text()).toContain("event: result");
  expect(await sdk.plan([change], target)).toHaveProperty("steps");
}, 60000);
it("ships SARIF through the built CLI and exits 2 on a blocker", async () => {
  const file = fileURLToPath(new URL("../../cli/dist/index.js", import.meta.url));
  const err = await promisify(execFile)(
    process.execPath,
    [file, "review", change, "--target", target, "--format", "sarif"],
    { env: { ...process.env, TRIAGE_API_URL: base, TRIAGE_TOKEN: token } },
  ).catch((e) => e);
  expect(err.code).toBe(2);
  expect(JSON.parse(err.stdout).runs[0].results.some((r: { level: string }) => r.level === "error")).toBe(
    true,
  );
}, 60000);
it("runs the pinned Action wrapper and produces SARIF even on BLOCK", async () => {
  const script = fileURLToPath(new URL("../../../action/review.mjs", import.meta.url));
  const err = await promisify(execFile)(process.execPath, [script], {
    env: {
      ...process.env,
      TRIAGE_API_URL: base,
      TRIAGE_TOKEN: token,
      TRANSPORT: change,
      TARGET: target,
      GITHUB_RUN_ID: "10",
      GITHUB_RUN_ATTEMPT: "1",
    },
  }).catch((e) => e);
  expect(err.code).toBe(2);
  expect(JSON.parse(err.stdout).version).toBe("2.1.0");
}, 60000);
it("authenticates Streamable HTTP per call, discovers five tools and reviews", async () => {
  const mcp = createMcp(base, "http://localhost:18043");
  expect((await mcp.request("http://localhost:18043/mcp", { method: "POST" })).status).toBe(401);
  const client = new Client({ name: "test", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost:18043/mcp"), {
    requestInit: { headers: { authorization: "Bearer " + token } },
    fetch: async (input, init) => mcp.fetch(new Request(input, init)),
  });
  await client.connect(transport);
  try {
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
      "explain_risk",
      "get_evidence",
      "plan_release",
      "review_transport",
      "search_incidents",
    ]);
    const r = await client.callTool({ name: "review_transport", arguments: { change, target } });
    expect(JSON.stringify(r.content)).toContain("BLOCK");
  } finally {
    await client.close();
  }
}, 60000);
it("requires a valid GitHub signature and posts the linked transport findings", async () => {
  const body = JSON.stringify({
    action: "opened",
    number: 9,
    repository: { full_name: "test/abap" },
    installation: { id: 123 },
    pull_request: { title: change, head: { sha: "a".repeat(40) } },
  });
  const send = (sig: string) =>
    h.app.request("/hooks/github", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-github-event": "pull_request",
        "x-hub-signature-256": sig,
      },
    });
  expect((await send("bad")).status).toBe(401);
  const r = await send(
    "sha256=" + createHmac("sha256", env.GITHUB_WEBHOOK_SECRET!).update(body).digest("hex"),
  );
  expect(await r.json()).toMatchObject({ decision: "BLOCK" });
  expect(check).toHaveBeenCalledWith(
    expect.objectContaining({
      conclusion: "failure",
      output: expect.objectContaining({
        annotations: expect.arrayContaining([expect.objectContaining({ start_line: 14 })]),
      }),
    }),
  );
  expect(comment).toHaveBeenCalledOnce();
}, 60000);
it("handles ETags, pagination, malformed CSV, atomic preview and scoped ticket status", async () => {
  const r = await h.req("GET", "/v1/changes?limit=1", { as: token });
  const page = (await r.json()) as { changes: unknown[]; nextCursor: string };
  expect(page.changes).toHaveLength(1);
  const next = await h.req("GET", "/v1/changes?limit=1&cursor=" + page.nextCursor, { as: token });
  expect(((await next.json()) as typeof page).changes).not.toEqual(page.changes);
  expect(
    (
      await h.req("GET", "/v1/changes?limit=1", {
        as: token,
        headers: { "if-none-match": r.headers.get("etag")! },
      })
    ).status,
  ).toBe(304);
  const csv = "TRKORR,AS4USER,AS4TEXT,Ticket\nK4DK990099,PRIYA,Tax,FI-21";
  const post = (body: unknown) => h.req("POST", "/v1/changes/import", { as: token, body });
  expect((await post({ csv: "bad" })).status).toBe(400);
  const preview = (await (await post({ csv })).json()) as { digest: string };
  expect((await post({ csv: csv + "x", confirm: preview.digest })).status).toBe(409);
  expect((await post({ csv, confirm: preview.digest })).status).toBe(200);
  expect((await post({ csv, confirm: preview.digest })).status).toBe(409);
  for (const provider of ["jira", "servicenow"]) {
    const jira = provider === "jira",
      ticket = jira ? "FI-21" : "CHG00021";
    const prefix = provider.toUpperCase();
    env[prefix + "_URL"] = jira ? "https://a.atlassian.net" : "https://a.service-now.com";
    env[prefix + "_WORKSPACE"] = ws;
    env[prefix + "_AUTHORIZATION"] = "Bearer test";
    h.platform.fetch = async () =>
      Response.json(
        jira
          ? { key: ticket, fields: { status: { name: "Open" } } }
          : { result: [{ number: ticket, state: "Open" }] },
      );
    const result = await h.req("POST", "/v1/changes/K4DK990099/ticket", {
      as: token,
      body: { ticket, provider },
    });
    expect(await result.json()).toMatchObject({ status: "Open", ticket });
  }
});
it("pins public destinations, signs deliveries, logs retries and replays with a fresh ID", async () => {
  for (const ip of ["127.0.0.1", "10.0.0.2", "169.254.169.254", "::1", "::ffff:127.0.0.1", "fc00::1"])
    expect(publicAddress(ip)).toBe(false);
  expect(publicAddress("8.8.8.8")).toBe(true);
  expect(() => hookUrl("https://localhost/")).toThrow();
  const id = randomUUID(),
    key = "secret",
    secret = await h.platform.vault.sealFor(ws, "webhook:" + id, key);
  await withWorkspace(h.platform.db, ws, (tx) =>
    tx.insert(schema.webhooks).values({ id, workspaceId: ws, secret, url: "https://example.com/notify" }),
  );
  await new Triage(base, token).review(change, target);
  const delivery = starts.at(-1)!;
  expect(delivery).toBeTruthy();
  let calls = 0;
  const activity = webhookActivity(
    { db: h.platform.db, openSecret: (...args) => h.platform.vault.openFor(...args) },
    async (_url, payload, headers) => {
      const d = headers["x-triage-delivery"]!;
      expect(headers["x-triage-signature"]).toBe(
        "sha256=" +
          createHmac("sha256", key)
            .update(headers["x-triage-timestamp"] + "." + d + "." + payload)
            .digest("hex"),
      );
      return ++calls === 1 ? 503 : 204;
    },
  );
  const send = (attempt: number) =>
    activity(
      { id: delivery },
      {
        workspaceId: ws,
        attempt,
        runId: delivery,
        seq: 1,
        key: delivery,
        now: 0,
        signal: new AbortController().signal,
      },
    );
  await expect(send(1)).rejects.toThrow("Transient");
  await send(2);
  await send(3);
  expect(calls).toBe(2);
  const log = await h.req("GET", "/v1/webhooks/" + id + "/deliveries", { as: user });
  expect(await log.json()).toMatchObject({ items: [{ attempts: 2, status: "delivered" }] });
  const result = await h.req("POST", "/v1/webhooks/deliveries/" + delivery + "/replay", { as: user });
  expect(result.status).toBe(200);
  expect(starts).toHaveLength(2);
  expect(starts[1]).not.toBe(delivery);
}, 60000);
