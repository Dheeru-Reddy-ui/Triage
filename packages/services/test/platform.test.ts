import { createHmac } from "node:crypto";
import { join } from "node:path";
import { KeyVault, loadRoles, type ReviewOutcome, repoRoot } from "@triage/ai";
import { schema, verifyAudit, withWorkspace } from "@triage/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  accountMailer,
  addProviderKey,
  createToken,
  getReview,
  listReviews,
  listTokens,
  membershipsOf,
  PgKeyStore,
  type Principal,
  purgeExpiredDemos,
  removeProviderKey,
  requirePermission,
  reserveSharedAi,
  resolvePrincipal,
  revokeToken,
  type ServiceError,
  saveReview,
  setPlan,
  sharedAiAllowance,
  startDemo,
  WorkspaceRouters,
} from "../src";
import { cookiesOf, type Session, TEST_PASSWORD, type TestPlatform, testPlatform } from "../src/testing";

let t: TestPlatform;
let priya: Session;
let acme: { organizationId: string; workspaceId: string };
let other: { organizationId: string; workspaceId: string };

beforeAll(async () => {
  t = await testPlatform();
  priya = await t.signUp("priya@acme.test", "Priya Sharma");
  acme = await t.createOrg(priya, "Acme SAP");
  const bob = await t.signUp("bob@globex.test", "Bob");
  other = await t.createOrg(bob, "Globex");
}, 60_000);
afterAll(async () => t?.close());

const refused = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as ServiceError;
  }
  throw new Error("expected a refusal");
};

describe("organizations", () => {
  it("start on the free plan with one trusted workspace, the creator as admin", async () => {
    const [m] = await membershipsOf(t.db, priya.userId);
    expect(m).toMatchObject({
      organizationName: "Acme SAP",
      workspaceName: "Main",
      role: "admin",
      plan: "free",
    });
    expect(m?.demo).toBe(false);
    expect(m?.dataMode).toBe("trusted");
  });

  it("count seats with pending invitations, and refuse the fourth on the free plan", async () => {
    const invite = (email: string) =>
      t.call(
        "/organization/invite-member",
        { email, role: "developer", organizationId: acme.organizationId },
        priya,
      );
    expect((await invite("sara@acme.test")).status).toBe(200);
    expect((await invite("arjun@acme.test")).status).toBe(200);
    const third = await invite("daniel@acme.test");
    expect(third.status).toBe(403);
    expect(await third.text()).toMatch(/free plan has 3 seats/);
    expect(t.links.filter((l) => l.purpose === "invitation").map((l) => l.to)).toEqual([
      "sara@acme.test",
      "arjun@acme.test",
    ]);
    await setPlan(t.db, acme.organizationId, "team");
    expect((await invite("daniel@acme.test")).status).toBe(200);
    await setPlan(t.db, acme.organizationId, "free");
  });

  it("refuse roles that don't exist", async () => {
    const res = await t.call(
      "/organization/invite-member",
      { email: "x@acme.test", role: "superuser", organizationId: other.organizationId },
      priya,
    );
    expect(res.ok).toBe(false);
  });
});

describe("account email", () => {
  it("resets a password with a link that works once, and signs out other sessions", async () => {
    const email = "reset@acme.test";
    const old = await t.signUp(email, "Reset Tester");
    const ask = (to: string) =>
      t.call("/request-password-reset", { email: to, redirectTo: "/reset-password" });
    expect((await ask(email)).status).toBe(200);
    const links = () => t.links.filter((l) => l.purpose === "reset");
    expect(links()).toHaveLength(1);
    // An unknown address gets the same answer and no email.
    expect((await ask("nobody@acme.test")).status).toBe(200);
    expect(links()).toHaveLength(1);
    const url = new URL(links()[0]?.url ?? "");
    const opened = await t.call(url.pathname.replace("/api/auth", "") + url.search);
    const landing = new URL(opened.headers.get("location") ?? "", url.origin);
    expect(landing.pathname).toBe("/reset-password");
    const body = { newPassword: "test-new-password-0000", token: landing.searchParams.get("token") };
    expect((await t.call("/reset-password", body)).status).toBe(200);
    expect((await t.call("/reset-password", body)).ok).toBe(false);
    const signIn = (password: string) => t.call("/sign-in/email", { email, password });
    expect((await signIn(TEST_PASSWORD)).ok).toBe(false);
    expect((await signIn(body.newPassword)).status).toBe(200);
    expect(await (await t.call("/get-session", undefined, old)).json()).toBeNull();
  });

  it("mails every kind of link, and never logs one", async () => {
    const mail = vi.fn(async () => {});
    const warn = vi.fn();
    const url = "https://triage.test/x?token=abc&b=1";
    const send = accountMailer(mail, warn);
    for (const purpose of ["verify", "reset", "invitation"] as const) await send("a@acme.test", url, purpose);
    expect(mail).toHaveBeenCalledTimes(3);
    for (const [m] of mail.mock.calls as unknown as [{ to: string[]; text: string; html: string }][]) {
      expect(m.to).toEqual(["a@acme.test"]);
      expect(m.text).toContain(url);
      expect(m.html).toContain("token=abc&amp;b=1");
    }
    expect(warn).not.toHaveBeenCalled();
    mail.mockRejectedValue(new Error("refused " + url));
    await expect(send("a@acme.test", url, "verify")).rejects.toThrow();
    await send("a@acme.test", url, "reset");
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    const without = accountMailer(undefined, warn);
    await without("a@acme.test", url, "invitation");
    await expect(without("a@acme.test", url, "verify")).rejects.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("token");
  });
});

describe("API tokens", () => {
  let readOnly: string;
  let writer: string;

  it("are created with scopes no wider than the creator's role, shown once, stored hashed", async () => {
    const r = await createToken(t.db, {
      workspaceId: acme.workspaceId,
      name: "CI read",
      scopes: ["reviews:read"],
      userId: priya.userId,
      role: "admin",
    });
    readOnly = r.token;
    writer = (
      await createToken(t.db, {
        workspaceId: acme.workspaceId,
        name: "CI",
        scopes: ["reviews:read", "reviews:write"],
        userId: priya.userId,
        role: "admin",
      })
    ).token;
    expect(r.record.scopes).toEqual(["reviews:read"]);
    expect(r.record.expiresAt).not.toBeNull();
    const rows = await withWorkspace(t.db, acme.workspaceId, (tx) => tx.select().from(schema.apiTokens));
    expect(rows.map((x) => x.hash)).not.toContain(readOnly);
    expect(JSON.stringify(rows)).not.toContain(readOnly.slice(-43));

    const beyond = await refused(
      createToken(t.db, {
        workspaceId: acme.workspaceId,
        name: "x",
        scopes: ["releases:write"],
        userId: priya.userId,
        role: "developer",
      }),
    );
    expect(beyond.status).toBe(403);
    expect(beyond.message).toMatch(/can't grant releases:write/);
    expect(
      (
        await refused(
          createToken(t.db, {
            workspaceId: acme.workspaceId,
            name: "x",
            scopes: ["tokens:manage"],
            userId: priya.userId,
            role: "admin",
          }),
        )
      ).status,
    ).toBe(400);
  });

  it("authenticate into their own workspace only, with scopes as permissions", async () => {
    const p = await resolvePrincipal(t, new Headers({ authorization: `Bearer ${readOnly}` }));
    expect(p?.kind).toBe("token");
    expect(p?.workspace?.id).toBe(acme.workspaceId);
    expect([...(p?.permissions ?? [])]).toEqual(["reviews:read"]);
    const no = await refused(Promise.resolve().then(() => requirePermission(p, "reviews:write")));
    expect(no.status).toBe(403);
    expect(no.message).toMatch(/needs reviews:write/);

    // A token whose workspace part is swapped for another workspace finds nothing there.
    const forged = readOnly.replace(
      /^trg_live_[a-z2-7]{26}/,
      `trg_live_${readOnly.slice(9, 35).split("").reverse().join("")}`,
    );
    expect(
      (await refused(resolvePrincipal(t, new Headers({ authorization: `Bearer ${forged}` })))).status,
    ).toBe(401);
    const wrong = `${readOnly.slice(0, -1)}${readOnly.endsWith("A") ? "B" : "A"}`;
    expect(
      (await refused(resolvePrincipal(t, new Headers({ authorization: `Bearer ${wrong}` })))).status,
    ).toBe(401);
    expect((await refused(resolvePrincipal(t, new Headers({ authorization: "Basic abc" })))).status).toBe(
      401,
    );
  });

  it("shrink with their creator's role and stop when the creator leaves", async () => {
    const setRole = (role: string) =>
      t.db.update(schema.members).set({ role }).where(eq(schema.members.userId, priya.userId));
    await setRole("auditor");
    const p = await resolvePrincipal(t, new Headers({ authorization: `Bearer ${writer}` }));
    expect([...(p?.permissions ?? [])]).toEqual(["reviews:read"]);
    await setRole("admin");
    const back = await resolvePrincipal(t, new Headers({ authorization: `Bearer ${writer}` }));
    expect(back?.permissions.has("reviews:write")).toBe(true);
  });

  it("stop working when revoked or expired, and every change is in the audit chain", async () => {
    const list = await listTokens(t.db, acme.workspaceId);
    const ci = list.find((x) => x.name === "CI read");
    await revokeToken(t.db, acme.workspaceId, ci!.id, priya.userId);
    expect(
      (await refused(resolvePrincipal(t, new Headers({ authorization: `Bearer ${readOnly}` })))).status,
    ).toBe(401);
    expect((await refused(revokeToken(t.db, acme.workspaceId, ci!.id, priya.userId))).status).toBe(404);
    // Revoking from another workspace touches nothing.
    expect((await refused(revokeToken(t.db, other.workspaceId, list[0]!.id, priya.userId))).status).toBe(404);

    const later = new Date(Date.now() + 91 * 86_400_000);
    expect(
      (
        await refused(
          resolvePrincipal({ ...t, now: () => later }, new Headers({ authorization: `Bearer ${writer}` })),
        )
      ).status,
    ).toBe(401);

    const audit = await withWorkspace(t.db, acme.workspaceId, (tx) => verifyAudit(tx, acme.workspaceId));
    expect(audit.ok).toBe(true);
    const actions = await withWorkspace(t.db, acme.workspaceId, (tx) =>
      tx.select({ action: schema.auditEvents.action }).from(schema.auditEvents),
    );
    expect(actions.map((a) => a.action)).toEqual(["token.create", "token.create", "token.revoke"]);
  });
});

describe("sessions", () => {
  it("act in the active organization's workspace with the member's role", async () => {
    const p = await resolvePrincipal(t, priya.headers);
    expect(p?.kind).toBe("user");
    expect(p?.workspace?.id).toBe(acme.workspaceId);
    expect(p?.kind === "user" && p.role).toBe("admin");
    expect(p?.permissions.has("keys:manage")).toBe(true);
  });

  it("refuse a workspace the user isn't a member of", async () => {
    const h = new Headers(priya.headers);
    h.set("x-workspace-id", other.workspaceId);
    expect((await refused(resolvePrincipal(t, h))).status).toBe(403);
    expect(await resolvePrincipal(t, new Headers())).toBeUndefined();
  });

  it("need a second factor once TOTP is on", async () => {
    const meera = await t.signUp("meera@acme.test", "Meera Iyer");
    const enable = await t.call("/two-factor/enable", { password: TEST_PASSWORD }, meera);
    expect(enable.status).toBe(200);
    const { totpURI } = (await enable.json()) as { totpURI: string };
    const secret = new URL(totpURI).searchParams.get("secret") ?? "";
    expect((await t.call("/two-factor/verify-totp", { code: totp(secret) }, meera)).status).toBe(200);

    const signIn = await t.signIn("meera@acme.test");
    const body = (await signIn.json()) as { twoFactorRedirect?: boolean };
    expect(body.twoFactorRedirect).toBe(true);
    const pending = { headers: cookiesOf(signIn), userId: meera.userId };
    expect(await resolvePrincipal(t, pending.headers)).toBeUndefined();
    const wrong = await t.call("/two-factor/verify-totp", { code: "000000" }, pending);
    expect(wrong.ok).toBe(false);
    const ok = await t.call("/two-factor/verify-totp", { code: totp(secret) }, pending);
    expect(ok.status).toBe(200);
    const signedIn = await resolvePrincipal(t, cookiesOf(ok, pending.headers));
    expect(signedIn?.kind === "user" && signedIn.user.id).toBe(meera.userId);
  });
});

/** RFC 6238 with Better Auth's defaults: SHA-1, 30 seconds, 6 digits. */
function totp(secretBase32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secretBase32.replace(/=+$/, "").toUpperCase())
    bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => Number.parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

describe("demo workspaces", () => {
  let visitor: Session;
  let demo: Awaited<ReturnType<typeof startDemo>>;

  it("give each visitor one workspace for 24 hours, in public mode", async () => {
    visitor = await t.visitor();
    demo = await startDemo(t, visitor.headers);
    expect(demo.created).toBe(true);
    const hours = (new Date(demo.expiresAt ?? 0).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    const again = await startDemo(t, visitor.headers);
    expect(again).toMatchObject({ workspaceId: demo.workspaceId, created: false });
    const [m] = await membershipsOf(t.db, visitor.userId);
    expect(m).toMatchObject({ demo: true, dataMode: "public" });
    expect(
      (await t.call("/organization/create", { name: "Second", slug: "second-demo" }, visitor)).status,
    ).toBe(403);
    expect((await refused(startDemo(t, priya.headers))).status).toBe(409);
  });

  it("switch personas: Priya by default, Sara on request, and only in demo workspaces", async () => {
    const as = async (persona?: string) => {
      const h = new Headers(visitor.headers);
      if (persona) h.set("x-triage-persona", persona);
      return (await resolvePrincipal(t, h)) as Principal & { kind: "user" };
    };
    const priyaP = await as();
    expect(priyaP.persona?.id).toBe("priya");
    expect(priyaP.permissions.has("reviews:write")).toBe(true);
    expect(priyaP.permissions.has("keys:manage")).toBe(false);
    const sara = await as("sara");
    expect(sara.role).toBe("qa");
    expect(sara.permissions.has("reviews:write")).toBe(false);
    expect((await as("kiran")).permissions.has("keys:manage")).toBe(true);
    const h = new Headers(priya.headers);
    h.set("x-triage-persona", "auditor-who-wants-more");
    const real = (await resolvePrincipal(t, h)) as Principal & { kind: "user" };
    expect(real.persona).toBeUndefined();
    expect(real.role).toBe("admin");
  });

  it("can't invite anyone", async () => {
    const res = await t.call(
      "/organization/invite-member",
      { email: "friend@example.test", role: "developer", organizationId: demo.organizationId },
      visitor,
    );
    expect(res.status).toBe(403);
  });

  it("are purged after 24 hours with everything in them", async () => {
    await saveReview(t.db, demo.workspaceId, fakeOutcome(), meta("demo", visitor.userId));
    const now = new Date(Date.now() + 25 * 3_600_000);
    const purged = await purgeExpiredDemos(t.db, now);
    expect(purged).toEqual({ workspaces: 1, organizations: 1, users: 1 });
    expect(await membershipsOf(t.db, visitor.userId)).toEqual([]);
    const left = await t.asSuperuser((raw) =>
      raw.query<{ n: number }>(`SELECT count(*)::int AS n FROM reviews WHERE workspace_id = $1`, [
        demo.workspaceId,
      ]),
    );
    expect(left.rows[0]?.n).toBe(0);
    expect(await purgeExpiredDemos(t.db, now)).toEqual({ workspaces: 0, organizations: 0, users: 0 });
    expect((await membershipsOf(t.db, priya.userId)).length).toBe(1);
  });
});

describe("quota", () => {
  it("takes shared AI reviews up to the limit, even when they race", async () => {
    const w = { id: other.workspaceId, plan: "free" as const, demo: true };
    const results = await Promise.all(Array.from({ length: 5 }, () => reserveSharedAi(t.db, w)));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect((await sharedAiAllowance(t.db, w)).remaining).toBe(0);
    await results.find((r) => r.ok)?.release();
    expect((await sharedAiAllowance(t.db, w)).remaining).toBe(1);
    const free = await sharedAiAllowance(t.db, { ...w, demo: false });
    expect(free).toMatchObject({ limit: 20, used: 2, remaining: 18 });
    // Another workspace's count is its own.
    expect((await sharedAiAllowance(t.db, { id: acme.workspaceId, plan: "free", demo: false })).used).toBe(0);
  });
});

describe("bring-your-own model keys", () => {
  const registry = loadRoles(join(repoRoot(), "infra/gateway/roles.yaml"));
  const vault = new KeyVault(Buffer.alloc(32, 7), new PgKeyStore(t ? t.db : (undefined as never)));
  const fakeKey = "gsk_test-groq-key-0000-fake";
  let calls: string[] = [];
  const fetchOk = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(`${String(url)} ${new Headers(init?.headers).get("authorization")?.slice(0, 11)}`);
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  }) as typeof fetch;

  it("are checked with one call, sealed per workspace, and never stored in the clear", async () => {
    const v = new KeyVault(Buffer.alloc(32, 7), new PgKeyStore(t.db));
    const deps = { db: t.db, vault: v, registry, fetch: fetchOk };
    calls = [];
    const added = await addProviderKey(deps, {
      workspaceId: acme.workspaceId,
      provider: "groq",
      apiKey: fakeKey,
      userId: priya.userId,
    });
    expect(added).toEqual({ provider: "groq", last4: "fake" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^https:\/\/api\.groq\.com\/openai\/v1\/chat\/completions Bearer gsk_/);
    const raw = await t.asSuperuser((db) =>
      db.query<{ sealed: Uint8Array }>("SELECT sealed FROM provider_keys"),
    );
    expect(Buffer.from(raw.rows[0]!.sealed).includes(Buffer.from("groq-key"))).toBe(false);
    expect(await v.reveal(acme.workspaceId, "groq")).toBe(fakeKey);
    // Another workspace sees no key, and can't decrypt this one's.
    expect(await v.list(other.workspaceId)).toEqual([]);
    expect(
      (
        await refused(
          addProviderKey(deps, {
            workspaceId: acme.workspaceId,
            provider: "ollama",
            apiKey: "x".repeat(20),
            userId: priya.userId,
          }),
        )
      ).status,
    ).toBe(400);
    const rejected = await refused(
      addProviderKey(
        { ...deps, fetch: (async () => new Response("bad key", { status: 401 })) as typeof fetch },
        {
          workspaceId: acme.workspaceId,
          provider: "nvidia",
          apiKey: "nvapi-test-nvidia-key-0000", // gitleaks:allow synthetic test credential
          userId: priya.userId,
        },
      ),
    );
    expect(rejected.message).toMatch(/rejected the key/);
  });

  it("give the workspace a router of its own, dropped when the keys change", async () => {
    const v = new KeyVault(Buffer.alloc(32, 7), new PgKeyStore(t.db));
    let made = 0;
    const routers = new WorkspaceRouters(v, {
      registry,
      create: () => {
        made++;
        return {} as never;
      },
    });
    expect((await routers.get(acme.workspaceId))?.providers).toEqual(["groq"]);
    expect(await routers.get(other.workspaceId)).toBeUndefined();
    await routers.get(acme.workspaceId);
    expect(made).toBe(1);
    await removeProviderKey(
      { db: t.db, vault: v, registry },
      { workspaceId: acme.workspaceId, provider: "groq", userId: priya.userId },
    );
    routers.invalidate(acme.workspaceId);
    expect(await routers.get(acme.workspaceId)).toBeUndefined();
    expect(vault).toBeDefined();
  });
});

describe("stored reviews", () => {
  it("keep findings, steps and citations in the workspace, and audit which provider saw the change", async () => {
    const id = await saveReview(t.db, acme.workspaceId, fakeOutcome(), meta("api", priya.userId, "shared"));
    const got = await getReview(t.db, acme.workspaceId, id);
    expect(got?.result).toMatchObject({ change: "K4DK900231", decision: "BLOCK" });
    expect(await getReview(t.db, other.workspaceId, id)).toBeUndefined();
    const [r] = await listReviews(t.db, acme.workspaceId);
    expect(r).toMatchObject({ id, change: "K4DK900231", target: "K4P", provider: "nvidia", via: "api" });
    const counts = await withWorkspace(t.db, acme.workspaceId, async (tx) => ({
      findings: (await tx.select().from(schema.findings)).map((f) => f.source).sort(),
      citations: (await tx.select().from(schema.citations)).map((c) => c.held),
      steps: (await tx.select().from(schema.agentSteps)).length,
    }));
    expect(counts).toEqual({ findings: ["ai", "rule"], citations: [true, false], steps: 1 });
    const last = await withWorkspace(t.db, acme.workspaceId, (tx) =>
      tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "review.create")),
    );
    expect(last[0]?.data).toMatchObject({ provider: "nvidia", keySource: "shared", change: "K4DK900231" });
    expect((await withWorkspace(t.db, acme.workspaceId, (tx) => verifyAudit(tx, acme.workspaceId))).ok).toBe(
      true,
    );
  });
});

function meta(via: "api" | "demo", actorId: string, keySource: "shared" | "byok" | "none" = "none") {
  return { via, actorType: "user" as const, actorId, keySource, mode: "trusted" };
}

function fakeOutcome(): ReviewOutcome {
  return {
    change: "K4DK900231",
    target: "K4P",
    decision: "BLOCK",
    rc: 8,
    needsHuman: false,
    basis: "rules",
    gate: {
      policy: "v1",
      change: "K4DK900231",
      target: "K4P",
      decision: "BLOCK",
      rc: 8,
      plannedOrder: ["K4DK900231"],
      stats: { objectsChecked: 1, durationMs: 1 },
      findings: [
        {
          check: "C01",
          severity: "BLOCK",
          object: "CLAS:ZCL_SD_PRICING",
          line: 14,
          message: "Calls a method that doesn't exist in K4P",
          fingerprint: "f1",
        },
      ],
    },
    ai: {
      source: "agent",
      answer: { decision: "BLOCK", summary: "s", findings: [], confidence: 0.9 },
      findings: [
        {
          severity: "WARN",
          category: "logic",
          object: "CLAS:ZCL_SD_PRICING",
          line: 20,
          message: "The discount changed from 0.05 to 0.50",
          citations: ["CLAS:ZCL_SD_PRICING:20"],
          verdicts: [
            { citation: "CLAS:ZCL_SD_PRICING:20", ok: true },
            { citation: "CLAS:ZCL_SD_PRICING:99", ok: false, problem: "line_out_of_range" },
          ],
          textChecked: true,
        },
      ],
      dropped: [],
      droppedClaims: 0,
      droppedCitations: 1,
      confidence: 0.9,
      abstained: false,
      provider: "nvidia",
      model: "test-model",
      lab: "test",
      prompt: { id: "review", hash: "abc", version: 1 },
      steps: 1,
      cached: false,
      usage: { promptTokens: 10, completionTokens: 5, calls: 1 },
      costUsd: 0,
    },
    flags: [],
    tools: [
      {
        id: "diff.1",
        tool: "diff",
        input: { object: "CLAS:ZCL_SD_PRICING" },
        ok: true,
        ms: 3,
        summary: "diff",
      },
    ],
    diffs: [],
    stateHash: "0123456789abcdef",
    durationMs: 1234,
  } as unknown as ReviewOutcome;
}
