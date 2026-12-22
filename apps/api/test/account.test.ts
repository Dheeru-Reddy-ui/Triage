import { schema } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { SlidingWindowLimiter } from "@triage/services";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cookiesOf, type Harness, harness, type Session } from "./helpers";

const landscape = demoLandscape();
const fetchOk = (async () => Response.json({ choices: [{ message: { content: "OK" } }] })) as typeof fetch;

describe("accounts, tokens and keys over HTTP", () => {
  let h: Harness;
  let kiran: Session;
  let priya: Session;
  let ws: { organizationId: string; workspaceId: string };

  beforeAll(async () => {
    h = await harness({ reviews: { landscape: () => landscape } }, { fetch: fetchOk });
    kiran = await h.t.signUp("kiran@acme.test", "Kiran Rao");
    ws = await h.t.createOrg(kiran, "Acme SAP");
    priya = await h.t.signUp("priya@acme.test", "Priya Sharma");
    // Priya joins as a developer through a real invitation.
    const inv = await h.req("POST", "/api/auth/organization/invite-member", {
      as: kiran,
      body: { email: "priya@acme.test", role: "developer", organizationId: ws.organizationId },
    });
    const { id } = (await inv.json()) as { id: string };
    const accepted = await h.req("POST", "/api/auth/organization/accept-invitation", {
      as: priya,
      body: { invitationId: id },
    });
    expect(accepted.status).toBe(200);
    priya.headers = cookiesOf(accepted, priya.headers);
  }, 60_000);
  afterAll(async () => h?.t.close());

  it("tells each caller who they are and what they may do", async () => {
    const me = (await (await h.req("GET", "/v1/me", { as: priya })).json()) as {
      kind: string;
      role: string;
      workspace: { id: string; plan: string; dataMode: string };
      permissions: string[];
      workspaces: Array<{ role: string }>;
    };
    expect(me).toMatchObject({
      kind: "user",
      role: "developer",
      workspace: { id: ws.workspaceId, plan: "free" },
    });
    expect(me.permissions).toContain("reviews:write");
    expect(me.permissions).not.toContain("keys:manage");
    expect((await h.req("GET", "/v1/me")).status).toBe(401);
  });

  it("lets a developer make a token within their role, see only their own, and revoke it", async () => {
    const tooMuch = await h.req("POST", "/v1/tokens", {
      as: priya,
      body: { name: "release bot", scopes: ["releases:write"] },
    });
    expect(tooMuch.status).toBe(403);
    expect(((await tooMuch.json()) as { error: string }).error).toMatch(/can't grant releases:write/);

    const made = await h.req("POST", "/v1/tokens", {
      as: priya,
      body: { name: "my CLI", scopes: ["reviews:write", "reviews:read"], expiresInDays: 30 },
    });
    expect(made.status).toBe(201);
    expect(made.headers.get("cache-control")).toBe("no-store");
    const { token, record } = (await made.json()) as {
      token: string;
      record: { id: string; prefix: string };
    };
    expect(record.prefix).toBe(`trg_live_…${token.slice(-4)}`);

    await h.req("POST", "/v1/tokens", { as: kiran, body: { name: "admin's", scopes: ["audit:read"] } });
    const mine = (await (await h.req("GET", "/v1/tokens", { as: priya })).json()) as {
      tokens: Array<{ name: string }>;
      scopes: string[];
    };
    expect(mine.tokens.map((t) => t.name)).toEqual(["my CLI"]);
    expect(mine.scopes).not.toContain("audit:read");
    const all = (await (await h.req("GET", "/v1/tokens", { as: kiran })).json()) as {
      tokens: Array<{ id: string; name: string }>;
    };
    expect(all.tokens.map((t) => t.name).sort()).toEqual(["admin's", "my CLI"]);
    const kiransToken = all.tokens.find((t) => t.name === "admin's");
    expect((await h.req("DELETE", `/v1/tokens/${kiransToken?.id}`, { as: priya })).status).toBe(404);

    // Tokens can't mint tokens.
    expect((await h.req("GET", "/v1/tokens", { as: token })).status).toBe(403);
    const me = (await (await h.req("GET", "/v1/me", { as: token })).json()) as {
      kind: string;
      permissions: string[];
    };
    expect(me).toMatchObject({ kind: "token", permissions: ["reviews:read", "reviews:write"] });

    expect((await h.req("DELETE", `/v1/tokens/${record.id}`, { as: priya })).status).toBe(204);
    expect((await h.req("GET", "/v1/me", { as: token })).status).toBe(401);
  });

  it("keeps model keys to admins, checks them, and never returns them", async () => {
    expect((await h.req("GET", "/v1/provider-keys", { as: priya })).status).toBe(403);
    const put = await h.req("PUT", "/v1/provider-keys/nvidia", {
      as: kiran,
      body: { apiKey: "nvapi-test-nvidia-key-0000" }, // gitleaks:allow synthetic test credential
    });
    expect(put.status).toBe(200);
    const listed = await (await h.req("GET", "/v1/provider-keys", { as: kiran })).text();
    expect(listed).toContain('"last4":"0000"');
    expect(listed).not.toContain("nvapi-test");
    expect(
      (await h.req("PUT", "/v1/provider-keys/local", { as: kiran, body: { apiKey: "x".repeat(12) } })).status,
    ).toBe(400);
    expect((await h.req("DELETE", "/v1/provider-keys/nvidia", { as: kiran })).status).toBe(204);
    expect((await h.req("DELETE", "/v1/provider-keys/nvidia", { as: kiran })).status).toBe(404);
  });

  it("lets only an admin change where the workspace's code may go, and audits it", async () => {
    expect((await h.req("PATCH", "/v1/workspace", { as: priya, body: { dataMode: "public" } })).status).toBe(
      403,
    );
    const res = await h.req("PATCH", "/v1/workspace", { as: kiran, body: { dataMode: "local" } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { dataMode: string }).dataMode).toBe("local");
    const [w] = await h.t.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws.workspaceId));
    expect(w?.dataMode).toBe("local");
  });
});

describe("rate limits", () => {
  it("hold each token to its own rate, with the standard headers", async () => {
    let now = 1_000_000;
    const h = await harness({}, { limiter: new SlidingWindowLimiter(() => now) });
    const u = await h.t.signUp("ci@acme.test", "CI");
    const ws = await h.t.createOrg(u, "Acme SAP");
    const token = await h.token(ws.workspaceId, u.userId, ["reviews:read"], 2);
    const first = await h.req("GET", "/v1/me", { as: token });
    expect(first.headers.get("ratelimit-limit")).toBe("2");
    expect(first.headers.get("ratelimit-remaining")).toBe("1");
    expect((await h.req("GET", "/v1/me", { as: token })).status).toBe(200);
    const third = await h.req("GET", "/v1/me", { as: token });
    expect(third.status).toBe(429);
    expect(Number(third.headers.get("retry-after"))).toBeGreaterThan(0);
    // The person behind it has their own budget.
    expect((await h.req("GET", "/v1/me", { as: u })).status).toBe(200);
    now += 120_000;
    expect((await h.req("GET", "/v1/me", { as: token })).status).toBe(200);
    await h.t.close();
  }, 60_000);

  it("key a request without credentials on the address the trusted proxy saw, not on what the client claims", async () => {
    const h = await harness(
      {},
      { limiter: new SlidingWindowLimiter(() => 0), platform: { proxyHops: 1, limits: { anonymous: 2 } } },
    );
    // The client writes whatever it likes on the left; the proxy appends the address it saw.
    const from = (xff: string) => h.req("GET", "/v1/demo/personas", { headers: { "x-forwarded-for": xff } });
    expect((await from("1.1.1.1, 10.0.0.5")).status).toBe(200);
    expect((await from("2.2.2.2, 10.0.0.5")).status).toBe(200);
    expect((await from("3.3.3.3, 10.0.0.5")).status).toBe(429);
    expect((await from("10.0.0.6")).status).toBe(200);
    await h.t.close();
  }, 60_000);
});

describe("the visitor demo over HTTP", () => {
  it("starts a workspace for an anonymous visitor and switches personas", async () => {
    const h = await harness({ reviews: { landscape: () => landscape } });
    const anon = await h.req("POST", "/api/auth/sign-in/anonymous", { body: {} });
    expect(anon.status).toBe(200);
    const visitor: Session = { headers: cookiesOf(anon), userId: "" };
    expect((await h.req("POST", "/v1/demo", { as: visitor })).status).toBe(200);
    const personas = (await (await h.req("GET", "/v1/demo/personas")).json()) as {
      personas: Array<{ id: string }>;
    };
    expect(personas.personas.map((p) => p.id)).toEqual([
      "priya",
      "meera",
      "arjun",
      "sara",
      "daniel",
      "kiran",
    ]);

    const me = (await (await h.req("GET", "/v1/me", { as: visitor })).json()) as {
      persona: { name: string };
      workspace: { demo: boolean; dataMode: string; expiresAt: string };
    };
    expect(me.persona.name).toBe("Priya");
    expect(me.workspace).toMatchObject({ demo: true, dataMode: "public" });

    const review = (headers: Record<string, string>) =>
      h.req("POST", "/v1/reviews", { as: visitor, headers, body: { change: "K4DK900231", target: "K4P" } });
    expect((await review({})).status).toBe(200);
    const asSara = await review({ "x-triage-persona": "sara" });
    expect(asSara.status).toBe(403);
    expect(((await asSara.json()) as { error: string }).error).toMatch(
      /^Sara \(QA\) can't start reviews: that needs reviews:write$/,
    );
    // The persona can come from the switcher's cookie too.
    const cookie = `${visitor.headers.get("cookie")}; triage_persona=daniel`;
    const daniel = (await (await h.req("GET", "/v1/me", { headers: { cookie } })).json()) as { role: string };
    expect(daniel.role).toBe("auditor");
    const list = (await (await h.req("GET", "/v1/reviews", { as: visitor })).json()) as {
      reviews: Array<{ via: string; actorType: string }>;
    };
    expect(list.reviews[0]).toMatchObject({ via: "demo", actorType: "demo" });
    await h.t.close();
  }, 60_000);
});

describe("sign-up to first review (P6 done-when: under 3 minutes)", () => {
  it("takes a new user from sign-up to a stored review over HTTP alone", async () => {
    const h = await harness({
      reviews: { landscape: () => landscape, offlineReason: "no shared key in this test" },
    });
    const started = performance.now();
    const signUp = await h.req("POST", "/api/auth/sign-up/email", {
      body: { email: "new@startup.test", password: "a long enough password", name: "New User" },
    });
    expect(signUp.status).toBe(200);
    const s: Session = { headers: cookiesOf(signUp), userId: "" };
    const org = await h.req("POST", "/api/auth/organization/create", {
      as: s,
      body: { name: "Startup SAP", slug: "startup-sap" },
    });
    expect(org.status).toBe(200);
    s.headers = cookiesOf(org, s.headers);
    const changes = (await (await h.req("GET", "/v1/changes", { as: s })).json()) as {
      changes: Array<{ id: string }>;
    };
    const review = await h.req("POST", "/v1/reviews", {
      as: s,
      body: { change: changes.changes[0]?.id, target: "K4P" },
    });
    expect(review.status).toBe(200);
    const ms = performance.now() - started;
    console.log(`sign-up to first stored review over HTTP: ${Math.round(ms)} ms of server time`);
    expect(ms).toBeLessThan(30_000);
    await h.t.close();
  }, 60_000);
});
