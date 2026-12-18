/**
 * What approvers receive and send back (plan P8): Slack's request signatures and button presses,
 * signed approval links, the release manifest's hash, and notifications on each channel.
 */
import { createHmac } from "node:crypto";
import { schema, withWorkspace } from "@triage/db";
import { describe, expect, it } from "vitest";
import {
  type ApprovalAsk,
  approvalEmail,
  canonicalJson,
  linkKey,
  manifestHash,
  manifestOf,
  notify,
  readLink,
  signLink,
  slackAction,
  slackMessage,
  TEAMS_HOST,
  teamsCard,
  verifySlack,
} from "../src/index";
import { testPlatform } from "../src/testing";

const SECRET = "test-slack-signing-secret-0000";
const NOW = Date.UTC(2026, 11, 17, 14, 0);

function signed(body: string, ts = Math.floor(NOW / 1000)) {
  const sig = `v0=${createHmac("sha256", SECRET).update(`v0:${ts}:${body}`).digest("hex")}`;
  return { ts: String(ts), sig };
}

const ask = (workspaceId: string, releaseId: string): ApprovalAsk => ({
  workspaceId,
  releaseId,
  releaseName: "Campaign pricing <script>",
  urgent: false,
  stageId: "approve-cab",
  stageTitle: "CAB approval",
  role: "cab",
  dueAt: NOW + 48 * 3_600_000,
  manifestHash: "ab".repeat(32),
  summary: "3 transports",
  releaseUrl: `http://localhost:3040/app/releases/${releaseId}`,
  approveUrl: "http://localhost:3040/approve/token",
});

describe("Slack", () => {
  it("accepts only requests Slack signed in the last five minutes", () => {
    const body = "payload=%7B%7D";
    const { ts, sig } = signed(body);
    expect(verifySlack(SECRET, ts, sig, body, NOW)).toBe(true);
    expect(verifySlack(SECRET, ts, sig, `${body}x`, NOW)).toBe(false);
    expect(verifySlack("another-secret-0000", ts, sig, body, NOW)).toBe(false);
    expect(verifySlack(SECRET, ts, sig, body, NOW + 6 * 60_000)).toBe(false);
    expect(verifySlack(SECRET, null, sig, body, NOW)).toBe(false);
    expect(verifySlack(SECRET, ts, "v0=00", body, NOW)).toBe(false);
    expect(verifySlack(SECRET, "12a", sig, body, NOW)).toBe(false);
  });

  it("reads the approve or reject press from an interaction, whatever the button's value claims", () => {
    const message = slackMessage(ask("ws-1", "rel-1"), "C0RELEASES");
    const actions = (
      message.blocks as Array<{ type: string; elements?: Array<{ action_id: string; value?: string }> }>
    ).find((b) => b.type === "actions");
    const approve = actions?.elements?.find((e) => e.action_id === "triage_approve");
    const reject = actions?.elements?.find((e) => e.action_id === "triage_reject");
    expect(JSON.parse(approve?.value ?? "{}")).toEqual({
      w: "ws-1",
      r: "rel-1",
      s: "approve-cab",
      d: "approve",
      h: "ab".repeat(32),
    });
    const payload = (action_id: string, value: string) =>
      `payload=${encodeURIComponent(JSON.stringify({ type: "block_actions", team: { id: "T01" }, user: { id: "U01", name: "meera" }, actions: [{ action_id, value }], response_url: "https://hooks.slack.com/actions/T01/1/x" }))}`;
    expect(slackAction(payload("triage_approve", approve?.value ?? ""))).toMatchObject({
      teamId: "T01",
      userId: "U01",
      userName: "meera",
      value: { d: "approve", r: "rel-1" },
    });
    // The reject button decides "reject", even with an approve value in it.
    expect(slackAction(payload("triage_reject", approve?.value ?? ""))?.value.d).toBe("reject");
    expect(slackAction(payload("triage_reject", reject?.value ?? ""))?.value.d).toBe("reject");
    expect(slackAction(payload("something_else", approve?.value ?? ""))).toBeUndefined();
    expect(slackAction(payload("triage_approve", "{not json"))).toBeUndefined();
    expect(slackAction("payload=%7Bbroken")).toBeUndefined();
    expect(slackAction("text=hello")).toBeUndefined();
  });
});

describe("signed approval links", () => {
  const key = linkKey("test-only-auth-secret-0123456789abcdef");
  const claims = {
    w: "ws-1",
    r: "rel-1",
    s: "approve-cab",
    h: "ab".repeat(32),
    e: Math.floor(NOW / 1000) + 60,
  };

  it("round-trip, and refuse tampering, other keys and expiry", () => {
    const token = signLink(key, claims);
    expect(readLink(key, token, NOW)).toEqual({ ok: true, claims });
    const [body, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...claims, s: "approve-qa" })).toString("base64url");
    expect(readLink(key, `${forged}.${sig}`, NOW)).toEqual({ ok: false, reason: "forged" });
    expect(readLink(linkKey("a-different-secret-000000000000000"), token, NOW)).toEqual({
      ok: false,
      reason: "forged",
    });
    expect(readLink(key, token, NOW + 61_000)).toEqual({ ok: false, reason: "expired" });
    expect(readLink(key, `${body}`, NOW)).toEqual({ ok: false, reason: "malformed" });
    expect(readLink(key, `${body}.${sig}.x`, NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("derive their key from the auth secret, not use it directly", () => {
    expect(linkKey("s1").equals(linkKey("s1"))).toBe(true);
    expect(linkKey("s1").equals(linkKey("s2"))).toBe(false);
    expect(linkKey("s1").toString("utf8")).not.toContain("s1");
  });
});

describe("the manifest", () => {
  it("hashes the same however its keys are ordered, and differently when anything changes", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: null, c: "x" }] })).toBe('{"a":[2,{"c":"x","d":null}],"b":1}');
    const base = {
      id: "rel-1",
      name: "Campaign pricing",
      kind: "normal" as const,
      route: { test: "K4Q", production: "K4P" },
      items: [{ kind: "transport" as const, ref: "K4DK900231" }],
      stages: [{ id: "validate", kind: "validate" as const }],
    };
    const h = manifestHash(manifestOf(base));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(manifestHash(manifestOf({ ...base }))).toBe(h);
    expect(manifestHash(manifestOf({ ...base, items: [{ kind: "transport", ref: "K4DK900224" }] }))).not.toBe(
      h,
    );
    expect(manifestHash(manifestOf({ ...base, route: { test: "K4Q", production: "K4X" } }))).not.toBe(h);
  });
});

describe("notifications", () => {
  it("go in the app always, and to Slack, Teams and email as the workspace set them up", async () => {
    const t = await testPlatform();
    const s = await t.signUp("lena@acme.test", "Lena Brandt");
    const { workspaceId } = await t.createOrg(s, "Acme Retail");
    const sealedUrl = Buffer.from("sealed:https://acme.webhook.office.com/webhookb2/test-0000");
    await withWorkspace(t.db, workspaceId, (tx) =>
      tx.insert(schema.integrations).values([
        { workspaceId, kind: "slack", config: { channel: "C0RELEASES" }, enabled: true },
        { workspaceId, kind: "teams", config: {}, sealed: sealedUrl, enabled: true },
        { workspaceId, kind: "email", config: { to: ["cab@acme.test", "not an address"] }, enabled: true },
      ]),
    );
    const posts: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
    const fake: typeof fetch = async (input, init) => {
      posts.push({
        url: String(input),
        auth: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const mails: Array<{ to: string[]; subject: string }> = [];
    const [release] = await withWorkspace(t.db, workspaceId, (tx) =>
      tx
        .insert(schema.releases)
        .values({
          workspaceId,
          name: "Campaign pricing",
          kind: "normal",
          status: "running",
          route: {},
          stages: [],
          via: "ui",
          createdBy: s.userId,
        })
        .returning({ id: schema.releases.id }),
    );
    const releaseId = release?.id ?? "";
    const attempts = await notify(
      t.db,
      {
        slackToken: "xoxb-test-0000",
        fetch: fake,
        mail: async (m) => {
          mails.push({ to: m.to, subject: m.subject });
        },
        openSecret: async (_ws, label, sealed) => {
          expect(label).toBe("teams-webhook");
          return sealed.toString("utf8").replace(/^sealed:/, "");
        },
      },
      ask(workspaceId, releaseId),
      "role:cab",
      "CAB approval: Campaign pricing",
    );
    expect(attempts.map((a) => `${a.channel}:${a.status}`)).toEqual([
      "inapp:sent",
      "slack:sent",
      "teams:sent",
      "email:sent",
    ]);
    expect(posts.map((p) => p.url)).toEqual([
      "https://slack.com/api/chat.postMessage",
      "https://acme.webhook.office.com/webhookb2/test-0000",
    ]);
    expect(posts[0]?.auth).toBe("Bearer xoxb-test-0000");
    expect(posts[0]?.body).toMatchObject({ channel: "C0RELEASES" });
    expect(JSON.stringify(posts[1]?.body)).toContain("Action.OpenUrl");
    expect(mails).toEqual([
      { to: ["cab@acme.test"], subject: "Campaign pricing <script>: CAB approval needed" },
    ]);
    const rows = await withWorkspace(t.db, workspaceId, (tx) => tx.select().from(schema.notifications));
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.releaseId === releaseId)).toBe(true);

    // Without the server's Slack app or mail server, those are skipped and say why; a webhook off
    // Microsoft's hosts is refused.
    const second = await notify(
      t.db,
      { fetch: fake, openSecret: async () => "https://attacker.example/hook" },
      ask(workspaceId, releaseId),
      "role:cab",
      "CAB approval: Campaign pricing",
    );
    expect(second.map((a) => `${a.channel}:${a.status}`)).toEqual([
      "inapp:sent",
      "slack:skipped",
      "teams:failed",
      "email:skipped",
    ]);
    expect(second.find((a) => a.channel === "teams")?.error).toContain("attacker.example");
    expect(posts).toHaveLength(2);
  }, 60_000);

  it("render without markup injection and only point Teams at Microsoft's hosts", () => {
    const mail = approvalEmail(ask("ws-1", "rel-1"));
    expect(mail.html).toContain('href="http://localhost:3040/approve/token"');
    expect(mail.html).not.toContain("<script>");
    expect(mail.text).toContain("Review and approve: http://localhost:3040/approve/token");
    expect(JSON.stringify(teamsCard(ask("ws-1", "rel-1")))).toContain("http://localhost:3040/approve/token");
    expect(TEAMS_HOST(new URL("https://acme.webhook.office.com/webhookb2/x"))).toBe(true);
    expect(TEAMS_HOST(new URL("https://prod-01.westeurope.logic.azure.com/workflows/x"))).toBe(true);
    expect(TEAMS_HOST(new URL("http://acme.webhook.office.com/x"))).toBe(false);
    expect(TEAMS_HOST(new URL("https://webhook.office.com.attacker.example/x"))).toBe(false);
    expect(TEAMS_HOST(new URL("https://notwebhook.office.com/x"))).toBe(false);
  });
});
