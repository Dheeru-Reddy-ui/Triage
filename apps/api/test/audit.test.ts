/**
 * The audit routes (plan P9): who may read the log, its verification before and after someone edits a
 * row in the database, an anchor made on request, an event's inclusion proof, and the public keys.
 */
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { schema } from "@triage/db";
import { type AuditVault, auditVaultFrom } from "@triage/services";
import { beforeAll, describe, expect, it } from "vitest";
import { type Harness, harness, type Session } from "./helpers";

let h: Harness;
let vault: AuditVault;
let ws: string;
let admin: Session;
let auditor: Session;
let developer: Session;
let clock = Date.UTC(2026, 11, 14, 9);

beforeAll(async () => {
  vault = await auditVaultFrom({ seed: randomBytes(32).toString("base64") });
  h = await harness({ audit: { vault, now: () => new Date(clock) } });
  admin = await h.t.signUp("lena@acme.test", "Lena Brandt");
  const org = await h.t.createOrg(admin, "Acme Retail");
  ws = org.workspaceId;
  const member = async (email: string, name: string, role: string) => {
    const s = await h.t.signUp(email, name);
    await h.t.db
      .insert(schema.members)
      .values({ organizationId: org.organizationId, userId: s.userId, role });
    return s;
  };
  auditor = await member("daniel@acme.test", "Daniel Okafor", "auditor");
  developer = await member("priya@acme.test", "Priya Nair", "developer");
  // Something to audit: three API tokens.
  for (const name of ["ci", "cli", "editor"]) {
    const t = await h.req("POST", "/v1/tokens", { as: admin, body: { name, scopes: ["reviews:read"] } });
    expect(t.status).toBe(201);
  }
}, 60_000);

const get = async <T>(path: string, as: Session = auditor) => {
  const res = await h.req("GET", path, { as });
  return { status: res.status, body: (await res.json()) as T };
};

describe("the audit log", () => {
  it("is for auditors, admins, release managers and the CAB; not for developers or tokens", async () => {
    expect((await get("/v1/audit", developer)).status).toBe(403);
    const token = await h.token(ws, admin.userId, ["reviews:read"]);
    expect((await h.req("GET", "/v1/audit", { as: token })).status).toBe(403);
    const page = await get<{ events: Array<{ seq: number; action: string }>; next: number | null }>(
      "/v1/audit?limit=2",
    );
    expect(page.status).toBe(200);
    expect(page.body.events).toHaveLength(2);
    expect(page.body.events[0]!.seq).toBeGreaterThan(page.body.events[1]!.seq);
    expect(page.body.next).toBe(page.body.events[1]!.seq);
    const rest = await get<{ events: Array<{ seq: number }> }>(`/v1/audit?before=${page.body.next}`);
    expect(rest.body.events.every((e) => e.seq < (page.body.next ?? 0))).toBe(true);
    const tokens = await get<{ events: Array<{ action: string }> }>("/v1/audit?action=token");
    expect(tokens.body.events.length).toBeGreaterThan(0);
    expect(tokens.body.events.every((e) => e.action.includes("token"))).toBe(true);
  });

  it("verifies, anchors on an admin's request, proves each event, and serves what openssl checks", async () => {
    let v = await get<{ ok: boolean; anchors: unknown[]; unanchored: { count: number } | null }>(
      "/v1/audit/verify",
    );
    expect(v.body).toMatchObject({ ok: true, anchors: [] });
    expect(v.body.unanchored?.count).toBeGreaterThan(0);

    expect((await h.req("POST", "/v1/audit/anchors", { as: auditor })).status).toBe(403);
    const made = await h.req("POST", "/v1/audit/anchors", { as: admin });
    const anchor = ((await made.json()) as { anchor: { id: string; day: string; to: number; ok: boolean } })
      .anchor;
    expect(anchor).toMatchObject({ day: "2026-12-14", ok: true });
    const again = (await (await h.req("POST", "/v1/audit/anchors", { as: admin })).json()) as {
      anchor: null;
    };
    expect(again.anchor).toBeNull();

    v = await get("/v1/audit/verify");
    expect(v.body).toMatchObject({ ok: true });
    expect(v.body.anchors).toHaveLength(1);

    const proof = await get<{ anchored: boolean; holds: boolean; path: string[] }>(
      `/v1/audit/events/${anchor.to}/proof`,
    );
    expect(proof.body).toMatchObject({ anchored: true, holds: true });
    expect((await get(`/v1/audit/events/999999/proof`)).status).toBe(404);

    const s = await get<{ statement: string; signature: string; publicKeyPem: string }>(
      `/v1/audit/anchors/${anchor.id}/statement`,
    );
    const key = createPublicKey(s.body.publicKeyPem);
    expect(verify(null, Buffer.from(s.body.statement), key, Buffer.from(s.body.signature, "base64"))).toBe(
      true,
    );
    const keys = await get<{ current: string; keys: Array<{ id: string }>; rekor: { enabled: boolean } }>(
      "/v1/audit/keys",
    );
    expect(keys.body).toMatchObject({ current: vault.key.id, rekor: { enabled: false } });
  });

  it("names the edited row when someone changes the log in the database", async () => {
    const target = 2;
    await h.t.asSuperuser((raw) =>
      raw.query(`UPDATE audit_events SET actor_name = 'Someone else' WHERE workspace_id = $1 AND seq = $2`, [
        ws,
        target,
      ]),
    );
    const v = await get<{ ok: boolean; chain: { ok: boolean; brokenAt: number; reason: string } }>(
      "/v1/audit/verify",
    );
    expect(v.body.ok).toBe(false);
    expect(v.body.chain).toMatchObject({
      ok: false,
      brokenAt: target,
      reason: "event changed after it was written",
    });
    clock += 86_400_000;
  });
});

describe("the audit copilot", () => {
  type Answer = {
    status: "answered" | "refused";
    via?: string;
    template?: string;
    rows?: Array<Record<string, unknown>>;
    answer?: { text: string; citations: number[]; by: string };
    refs?: Array<{ n: number; seq?: number }>;
    reason?: string;
  };
  const ask = async (question: string, as: Session | string = auditor) => {
    const res = await h.req("POST", "/v1/audit/copilot", { as, body: { question } });
    return { status: res.status, body: (await res.json()) as Answer };
  };

  it("is for whoever reads the audit log", async () => {
    expect((await ask("What happened in the last 7 days?", developer)).status).toBe(403);
    const examples = await get<{ examples: Array<{ question: string }>; model: string }>("/v1/audit/copilot");
    expect(examples.body.model).toBe("none");
    expect(examples.body.examples.map((e) => e.question)).toContain("What happened in the last 7 days?");
  });

  it("answers an example question from the log, citing its events", async () => {
    const r = await ask("What happened in the last 7 days?");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "answered", via: "template", template: "recent-activity" });
    expect(r.body.rows?.some((x) => x.action === "token.create")).toBe(true);
    expect(r.body.answer?.text).toMatch(/audit events? in the last 7 days, newest first: .*\[1\]/);
    expect(r.body.refs?.[0]?.seq).toEqual(r.body.rows?.[0]?.seq);
  });

  it("says why it can't answer the rest without a model, and records the question either way", async () => {
    const r = await ask("Which transports touched pricing tables?");
    expect(r.body).toMatchObject({ status: "refused", reason: expect.stringMatching(/none is set up/) });
    const token = await h.token(ws, admin.userId, ["audit:read"]);
    expect((await ask("Which deployments were rolled back?", token)).body.status).toBe("answered");
    const log = await get<{
      events: Array<{ action: string; actorType: string; data: { question?: string } }>;
    }>("/v1/audit?action=copilot");
    expect(log.body.events.map((e) => [e.action, e.actorType, e.data.question])).toEqual([
      ["copilot.asked", "token", "Which deployments were rolled back?"],
      ["copilot.refused", "user", "Which transports touched pricing tables?"],
      ["copilot.asked", "user", "What happened in the last 7 days?"],
    ]);
  });

  it("takes a question of 3 to 500 characters", async () => {
    expect((await ask("?")).status).toBe(400);
  });
});
