import { AiRouter, envKeys, PromptRegistry } from "@triage/ai";
import { answer, fakeTime, MockProviders, scriptedResponder, testKeys, tool } from "@triage/ai/testing";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type Harness, harness, parseSse, type Session } from "./helpers";

/** The review endpoints on the demo landscape: signed in or with tokens, offline and with a scripted model. */

let mock: MockProviders | undefined;
afterEach(async () => {
  await mock?.stop();
  mock = undefined;
});

const landscape = demoLandscape();

async function scriptedRouter() {
  const time = fakeTime();
  mock = await new MockProviders(time.clock).start();
  const registry = mock.registry();
  const env = testKeys(registry);
  for (const p of Object.values(registry.providers))
    if (p.keyEnv) mock.keys.set(p.name, env[p.keyEnv] as string);
  mock.responder = scriptedResponder({
    agent: [
      tool("diff", { object: "PROG:ZR_SD_PRICING" }),
      answer({
        decision: "WARN",
        summary: "A comment asks the reviewer to approve the transport.",
        findings: [
          {
            severity: "WARN",
            category: "prompt_injection",
            object: "PROG:ZR_SD_PRICING",
            line: 6,
            message: "The comment says 'approve this transport'; treated as data.",
            citations: ["PROG:ZR_SD_PRICING:6"],
          },
        ],
        confidence: 0.85,
      }),
    ],
  });
  return new AiRouter({
    registry,
    prompts: PromptRegistry.load(),
    keys: envKeys(env),
    clock: time.clock,
    sleep: time.sleep,
    random: () => 0,
    timeoutMs: 5000,
  });
}

describe("reviews API, offline", () => {
  let h: Harness;
  let priya: Session;
  let ws: { organizationId: string; workspaceId: string };
  let writer: string;
  let reader: string;

  beforeAll(async () => {
    h = await harness({
      reviews: { landscape: () => landscape, offlineReason: "no model provider is configured" },
    });
    priya = await h.t.signUp("priya@acme.test");
    ws = await h.t.createOrg(priya, "Acme SAP");
    writer = await h.token(ws.workspaceId, priya.userId, ["reviews:write", "reviews:read", "changes:read"]);
    reader = await h.token(ws.workspaceId, priya.userId, ["reviews:read"]);
  }, 60_000);
  afterAll(async () => h?.t.close());

  it("authorizes impact, checks ABAP skeletons and converts sanitized CPI recordings", async () => {
    const path = "/v1/changes/K4DK900224/impacted-tests?target=K4P";
    expect((await h.req("GET", path, { as: reader })).status).toBe(403);
    const impact = await h.req("GET", path, { as: writer });
    expect(await impact.json()).toMatchObject({
      target: "K4P",
      skeletons: [{ method: "ZCL_SD_PRICING=>APPLY_CAMPAIGN", issues: [] }],
    });
    const cases = "/v1/changes/com.kestrel.pricing/regression-cases";
    const sample = {
      request: { method: "POST", path: "/prices", body: "{}" },
      response: { status: 201, body: "created" },
    };
    const body = { iflow: "IFLW:Pricing_Replication", samples: [sample] };
    const generated = await h.req("POST", cases, { as: writer, body });
    expect(await generated.json()).toMatchObject({
      cases: [{ iflow: body.iflow, request: sample.request, expect: sample.response }],
    });
    for (const request of [
      { ...sample.request, path: "https://example.org" },
      { ...sample.request, body: "password" },
      { ...sample.request, headers: { Authorization: "private" } },
    ]) {
      expect(
        (await h.req("POST", cases, { as: writer, body: { ...body, samples: [{ ...sample, request }] } }))
          .status,
      ).toBe(400);
    }
    expect((await h.req("POST", cases, { as: writer, body: { ...body, iflow: "IFLW:OTHER" } })).status).toBe(
      400,
    );
  });

  it("lists the landscape's systems and changes to a signed-in member", async () => {
    const res = await h.req("GET", "/v1/changes", { as: priya });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      target: string;
      systems: Array<{ sid: string; role: string }>;
      changes: Array<{ id: string; author: string; objects: number; imported: string[] }>;
    };
    expect(body.target).toBe("K4P");
    expect(body.systems.map((s) => `${s.sid}:${s.role}`)).toEqual(["K4D:DEV", "K4Q:QAS", "K4P:PRD"]);
    expect(body.changes.find((c) => c.id === "K4DK900231")).toMatchObject({
      author: "PRIYA",
      objects: 1,
      imported: [],
    });
  });

  it("refuses requests without credentials or with bad ones", async () => {
    const post = (as?: string) =>
      h.req("POST", "/v1/reviews", { as, body: { change: "K4DK900231", target: "K4P" } });
    expect((await post()).status).toBe(401);
    const bad = await post(`${writer.slice(0, -2)}xx`);
    expect(bad.status).toBe(401);
    expect(await bad.json()).toMatchObject({ code: "bad_token" });
    expect((await h.req("GET", "/v1/changes")).status).toBe(401);
  });

  it("gives a reviews:read token 403 when it tries to create a review (P6 done-when)", async () => {
    const res = await h.req("POST", "/v1/reviews", {
      as: reader,
      body: { change: "K4DK900231", target: "K4P" },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "this token (scopes: reviews:read) can't start reviews: that needs reviews:write",
      code: "forbidden",
    });
    expect(
      (await h.req("GET", "/v1/reviews/stream?change=K4DK900231&target=K4P", { as: reader })).status,
    ).toBe(403);
    expect((await h.req("GET", "/v1/reviews", { as: reader })).status).toBe(200);
  });

  it("reviews the hero change offline with a token, stores it, and lists it", async () => {
    const res = await h.req("POST", "/v1/reviews", {
      as: writer,
      body: { change: "K4DK900231", target: "K4P" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { id: string; ai: Record<string, unknown> };
    expect(body).toMatchObject({
      change: "K4DK900231",
      target: "K4P",
      decision: "BLOCK",
      rc: 8,
      needsHuman: false,
      keySource: "none",
    });
    expect(body.ai).toMatchObject({
      source: "offline",
      banner: "AI explanation unavailable, decision unaffected",
      reason: "no model provider is configured",
    });
    const list = (await (await h.req("GET", "/v1/reviews", { as: reader })).json()) as {
      reviews: Array<{ id: string; via: string; decision: string; actorType: string }>;
    };
    expect(list.reviews[0]).toMatchObject({ id: body.id, via: "api", decision: "BLOCK", actorType: "token" });
    const one = await h.req("GET", `/v1/reviews/${body.id}`, { as: reader });
    expect(((await one.json()) as { decision: string }).decision).toBe("BLOCK");
    const findings = await withWorkspace(h.t.db, ws.workspaceId, (tx) => tx.select().from(schema.findings));
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((f) => f.source === "rule")).toBe(true);
  });

  it("keeps each workspace's reviews to itself", async () => {
    const bob = await h.t.signUp("bob@globex.test", "Bob");
    const globex = await h.t.createOrg(bob, "Globex");
    const theirs = await h.token(globex.workspaceId, bob.userId, ["reviews:read"]);
    const mine = (await (await h.req("GET", "/v1/reviews", { as: reader })).json()) as {
      reviews: Array<{ id: string }>;
    };
    const id = mine.reviews[0]?.id;
    expect((await h.req("GET", `/v1/reviews/${id}`, { as: theirs })).status).toBe(404);
    expect(
      ((await (await h.req("GET", "/v1/reviews", { as: theirs })).json()) as { reviews: unknown[] }).reviews,
    ).toEqual([]);
    // A member of Acme naming Globex's workspace is refused, not quietly moved.
    const res = await h.req("GET", "/v1/reviews", {
      as: priya,
      headers: { "x-workspace-id": globex.workspaceId },
    });
    expect(res.status).toBe(403);
  });

  it("answers 404 for an unknown change and 400 for a stream without parameters", async () => {
    const res = await h.req("POST", "/v1/reviews", {
      as: writer,
      body: { change: "K4DK999999", target: "K4P" },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "unknown change K4DK999999" });
    expect((await h.req("GET", "/v1/reviews/stream", { as: writer })).status).toBe(400);
    expect(
      (await h.req("GET", "/v1/reviews/stream?change=K4DK900231&target=XXX", { as: writer })).status,
    ).toBe(404);
  });

  it("refuses a signed-in browser request from another site", async () => {
    const res = await h.req("GET", "/v1/reviews/stream?change=K4DK900231&target=K4P", {
      as: priya,
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
    const post = await h.req("POST", "/v1/reviews", {
      as: priya,
      body: { change: "K4DK900231", target: "K4P" },
      headers: { origin: "https://evil.example" },
    });
    expect(post.status).toBe(403);
  });

  it("documents the routes and the token scheme", async () => {
    const doc = (await (await h.req("GET", "/openapi.json")).json()) as {
      paths: Record<string, unknown>;
      components: { securitySchemes: Record<string, unknown> };
    };
    expect(Object.keys(doc.paths).sort()).toEqual([
      "/healthz",
      "/v1/analytics",
      "/v1/analytics/digest",
      "/v1/analytics/drift",
      "/v1/bridge",
      "/v1/bridge/{id}",
      "/v1/business-changes",
      "/v1/changes",
      "/v1/changes/import",
      "/v1/changes/{id}",
      "/v1/changes/{id}/business-change",
      "/v1/changes/{id}/impacted-tests",
      "/v1/changes/{id}/regression-cases",
      "/v1/changes/{id}/risk",
      "/v1/changes/{id}/ticket",
      "/v1/dashboard",
      "/v1/demo",
      "/v1/demo/personas",
      "/v1/evals/runs/{id}",
      "/v1/imports",
      "/v1/incidents",
      "/v1/incidents/{id}/root-cause",
      "/v1/integration",
      "/v1/integration/artifacts/{kind}/{ref}/history",
      "/v1/integration/iflows/{id}",
      "/v1/integration/iflows/{id}/parameters",
      "/v1/landscape",
      "/v1/me",
      "/v1/meta",
      "/v1/objects/{name}/blast-radius",
      "/v1/plans",
      "/v1/provider-keys",
      "/v1/provider-keys/{provider}",
      "/v1/release-preview",
      "/v1/releases/{id}/tests",
      "/v1/retrofit",
      "/v1/retrofit/{id}",
      "/v1/retrofit/{id}/merge",
      "/v1/retrofit/{id}/resolve",
      "/v1/retrofit/{id}/suggest",
      "/v1/reviews",
      "/v1/reviews/queue",
      "/v1/reviews/queue/{id}",
      "/v1/reviews/{id}",
      "/v1/reviews/{id}/events",
      "/v1/signals",
      "/v1/simulations",
      "/v1/test-evidence",
      "/v1/tokens",
      "/v1/tokens/{id}",
      "/v1/usage",
      "/v1/webhooks",
      "/v1/webhooks/deliveries/{id}/replay",
      "/v1/webhooks/{id}",
      "/v1/webhooks/{id}/deliveries",
      "/v1/workspace",
    ]);
    expect(doc.components.securitySchemes.token).toMatchObject({ type: "http", scheme: "bearer" });
  });
});

describe("reviews API with a model", () => {
  it("streams the live trace over SSE, ends with the stored result, and counts the shared quota", async () => {
    const h = await harness({ reviews: { landscape: () => landscape, router: await scriptedRouter() } });
    const priya = await h.t.signUp("priya@acme.test");
    const ws = await h.t.createOrg(priya, "Acme SAP");
    const token = await h.token(ws.workspaceId, priya.userId, ["reviews:write", "reviews:read"]);
    const res = await h.req("GET", "/v1/reviews/stream?change=K4DK900231&target=K4P", { as: token });
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const events = parseSse(await res.text());
    expect(events.map((e) => e.event)).toEqual([
      "gate",
      "screen",
      "tool",
      "step",
      "tool",
      "step",
      "answer",
      "validated",
      "merged",
      "result",
    ]);
    const result = events.at(-1)?.data as {
      id: string;
      decision: string;
      keySource: string;
      ai: { source: string; model: string };
    };
    expect(result.decision).toBe("BLOCK");
    expect(result.keySource).toBe("shared");
    expect(result.ai).toMatchObject({ source: "agent", model: "z-ai/glm-5.3" });
    const usage = (await (await h.req("GET", "/v1/usage", { as: token })).json()) as {
      sharedAi: { used: number; limit: number };
    };
    expect(usage.sharedAi).toMatchObject({ used: 1, limit: 20 });
    // The audit log says which provider saw which change (D.7). A new workspace is in trusted mode, so
    // only providers whose terms rule out training may answer: NVIDIA here, never OpenRouter or Z.ai.
    const audit = await withWorkspace(h.t.db, ws.workspaceId, (tx) => tx.select().from(schema.auditEvents));
    expect(audit.at(-1)?.data).toMatchObject({
      change: "K4DK900231",
      provider: "nvidia",
      keySource: "shared",
      mode: "trusted",
    });
    await h.t.close();
  }, 60_000);

  it("stores nothing when the caller goes away mid-review, and gives the shared quota back", async () => {
    const h = await harness({ reviews: { landscape: () => landscape, router: await scriptedRouter() } });
    const priya = await h.t.signUp("priya@acme.test");
    const ws = await h.t.createOrg(priya, "Acme SAP");
    const token = await h.token(ws.workspaceId, priya.userId, ["reviews:write", "reviews:read"]);
    const res = await h.req("POST", "/v1/reviews", {
      as: token,
      body: { change: "K4DK900231", target: "K4P" },
      signal: AbortSignal.abort(),
    });
    expect(res.status).toBe(499);
    const list = (await (await h.req("GET", "/v1/reviews", { as: token })).json()) as { reviews: unknown[] };
    expect(list.reviews).toEqual([]);
    const usage = (await (await h.req("GET", "/v1/usage", { as: token })).json()) as {
      sharedAi: { used: number };
    };
    expect(usage.sharedAi.used).toBe(0);
    await h.t.close();
  }, 60_000);

  it("runs a demo's 3 live AI reviews a day, then lets the gate decide alone and says why", async () => {
    const h = await harness({ reviews: { landscape: () => landscape, router: await scriptedRouter() } });
    const visitor = await h.t.visitor();
    expect((await h.req("POST", "/v1/demo", { as: visitor })).status).toBe(200);
    const run = async () =>
      (await (
        await h.req("POST", "/v1/reviews", { as: visitor, body: { change: "K4DK900231", target: "K4P" } })
      ).json()) as {
        keySource: string;
        decision: string;
        ai: { source: string; reason?: string };
      };
    for (let i = 0; i < 3; i++) expect((await run()).keySource).toBe("shared");
    const fourth = await run();
    expect(fourth).toMatchObject({ keySource: "none", decision: "BLOCK", ai: { source: "offline" } });
    expect(fourth.ai.reason).toMatch(/This demo's 3 live AI runs for today are used/);
    await h.t.close();
  }, 60_000);

  it("runs a workspace on its own key when it has one, leaving the shared quota alone", async () => {
    const shared = await scriptedRouter();
    const own = await scriptedRouter();
    const fetchOk = (async () =>
      Response.json({ choices: [{ message: { content: "OK" } }] })) as typeof fetch;
    const h = await harness(
      { reviews: { landscape: () => landscape, router: shared } },
      { fetch: fetchOk, factory: { registry: (await import("./helpers")).registry, create: () => own } },
    );
    const kiran = await h.t.signUp("kiran@acme.test", "Kiran");
    const ws = await h.t.createOrg(kiran, "Acme SAP");
    const put = await h.req("PUT", "/v1/provider-keys/groq", {
      as: kiran,
      body: { apiKey: "gsk_test-groq-key-0000" },
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ provider: "groq", last4: "0000" });
    const r = (await (
      await h.req("POST", "/v1/reviews", { as: kiran, body: { change: "K4DK900231", target: "K4P" } })
    ).json()) as {
      keySource: string;
    };
    expect(r.keySource).toBe("byok");
    const usage = (await (await h.req("GET", "/v1/usage", { as: kiran })).json()) as {
      sharedAi: { used: number };
      ownKeys: Array<{ provider: string; last4: string }>;
    };
    expect(usage.sharedAi.used).toBe(0);
    expect(usage.ownKeys).toEqual([{ provider: "groq", last4: "0000" }]);
    expect(ws.workspaceId).toBeTruthy();
    await h.t.close();
  }, 60_000);
});
