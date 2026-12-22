/**
 * The release policy through the API (plan P9): who reads and who changes the pack, a draft's tests,
 * activation, a backtest, a denied approval with its findings, a CAB approval signed with a passkey,
 * and the auditor's evidence pack.
 */
import { randomBytes } from "node:crypto";
import { LandscapeIndex } from "@triage/core";
import { schema } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { CONFIG_PATH } from "@triage/policies";
import {
  type AuditVault,
  auditVaultFrom,
  createPolicyEngine,
  linkKey,
  PgWorkflowStore,
  releaseActivities,
  unzip,
} from "@triage/services";
import { fakePasskey, registerPasskey } from "@triage/services/testing";
import { Engine, TestClock } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import { beforeAll, describe, expect, it } from "vitest";
import { type Harness, harness, type Session } from "./helpers";

const L = demoLandscape();
const idx = new LandscapeIndex(L);
const T0 = Date.UTC(2026, 11, 17, 14, 0);
const KEY = linkKey("test-only-auth-secret-0123456789abcdef");

let h: Harness;
let engine: Engine;
const clock = new TestClock(T0);
let ws: string;
let admin: Session;
let qa: Session;
let cab: Session;
let auditor: Session;
let releaseId: string;
let manifestHash: string;
let vault: AuditVault;

beforeAll(async () => {
  const policy = createPolicyEngine();
  vault = await auditVaultFrom({ seed: randomBytes(32).toString("base64") });
  h = await harness(
    {
      reviews: { landscape: () => L },
      releases: {
        workflows: {
          start: (r, t, i) => engine.start(r, t, i),
          signal: (r, n, p) => engine.signal(r, n, p),
          history: (r) => engine.history(r),
        },
        linkKey: KEY,
        policy,
        webauthn: { rpID: "localhost", origins: ["http://localhost:3040"] },
        vault,
      },
      policies: { engine: policy },
    },
    { platform: { now: () => new Date(clock.now()) } },
  );
  engine = new Engine({
    store: new PgWorkflowStore(h.t.db),
    workflows: releaseWorkflows,
    activities: releaseActivities({
      db: h.t.db,
      landscape: () => idx,
      links: { key: KEY, webUrl: "http://localhost:3040" },
      policy,
    }),
    clock,
  });
  admin = await h.t.signUp("lena@acme.test", "Lena Brandt");
  const org = await h.t.createOrg(admin, "Acme Retail");
  ws = org.workspaceId;
  await h.t.db.update(schema.orgPlans).set({ plan: "team" });
  const member = async (email: string, name: string, role: string) => {
    const s = await h.t.signUp(email, name);
    await h.t.db
      .insert(schema.members)
      .values({ organizationId: org.organizationId, userId: s.userId, role });
    return s;
  };
  qa = await member("sara@acme.test", "Sara Lind", "qa");
  cab = await member("arjun@acme.test", "Arjun Rao", "cab");
  auditor = await member("daniel@acme.test", "Daniel Okafor", "auditor");
}, 60_000);

const call = async <T>(method: string, path: string, as: Session | string, body?: unknown) => {
  const res = await h.req(method, path, { as, ...(body === undefined ? {} : { body }) });
  return { status: res.status, body: (await res.json()) as T };
};

describe("the policy routes", () => {
  let draft: string;

  it("show the pack to everyone in the workspace, and to tokens with policies:read", async () => {
    const pack = await call<{ hash: string; files: Array<{ path: string; builtin: boolean }> }>(
      "GET",
      "/v1/policies",
      auditor,
    );
    expect(pack.status).toBe(200);
    expect(pack.body.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(pack.body.files.find((f) => f.path === "triage/release.rego")).toMatchObject({ builtin: true });
    const token = await h.token(ws, admin.userId, ["policies:read"]);
    expect((await call("GET", "/v1/policies", token)).status).toBe(200);
    expect((await call("POST", "/v1/policies", token, { path: CONFIG_PATH, source: "{}" })).status).toBe(403);
  });

  it("let only admins save a version, which runs the pack's tests", async () => {
    const config = JSON.parse(
      (
        await call<{ files: Array<{ path: string; source: string }> }>("GET", "/v1/policies", admin)
      ).body.files.find((f) => f.path === CONFIG_PATH)?.source ?? "{}",
    ) as { controls: Record<string, string> };
    const source = JSON.stringify({ ...config, controls: { ...config.controls, ticket: "warn" } }, null, 2);
    expect((await call("POST", "/v1/policies", auditor, { path: CONFIG_PATH, source })).status).toBe(403);
    const bad = await call<{ code: string }>("POST", "/v1/policies", admin, { path: "etc/passwd", source });
    expect(bad.status).toBe(400);
    const made = await call<{ id: string; status: string; tests: { ok: boolean; passed: number } }>(
      "POST",
      "/v1/policies",
      admin,
      { path: CONFIG_PATH, source, message: "tickets warn for now" },
    );
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ status: "draft", tests: { ok: true } });
    draft = made.body.id;
    const tests = await call<{ ok: boolean; results: Array<{ name: string; prints?: unknown }> }>(
      "POST",
      `/v1/policies/${draft}/test`,
      auditor,
      { filter: "ticket_test" },
    );
    expect(tests.body.ok).toBe(true);
    expect(tests.body.results.length).toBe(5);
    expect(tests.body.results[0]).not.toHaveProperty("prints");
  });

  it("backtest a draft and activate it", async () => {
    const bt = await call<{ decisions: number; newlyAllowed: number }>(
      "POST",
      `/v1/policies/${draft}/backtest`,
      admin,
      {
        days: 30,
      },
    );
    expect(bt.status).toBe(201);
    expect(bt.body).toMatchObject({ decisions: 0, newlyAllowed: 0 });
    expect((await call("POST", `/v1/policies/${draft}/activate`, qa)).status).toBe(403);
    const on = await call<{ status: string; packHash: string }>(
      "POST",
      `/v1/policies/${draft}/activate`,
      admin,
    );
    expect(on.body.status).toBe("active");
    const pack = await call<{ hash: string; controls: Record<string, string> }>("GET", "/v1/policies", qa);
    expect(pack.body).toMatchObject({ hash: on.body.packHash, controls: { ticket: "warn" } });
    const again = await call<{ code: string }>("POST", `/v1/policies/${draft}/activate`, admin);
    expect(again.status).toBe(409);
    const versions = await call<{ versions: Array<{ id: string; status: string }> }>(
      "GET",
      `/v1/policies/versions?path=${encodeURIComponent(CONFIG_PATH)}`,
      auditor,
    );
    expect(versions.body.versions).toEqual([expect.objectContaining({ id: draft, status: "active" })]);
    const backtests = await call<{ backtests: unknown[] }>("GET", "/v1/policies/backtests", auditor);
    expect(backtests.body.backtests).toHaveLength(1);
  });
});

describe("an approval the policy denies", () => {
  it("answers 403 with the findings, and the decision is there to read", async () => {
    const made = await call<{ id: string }>("POST", "/v1/releases", admin, {
      name: "Campaign pricing",
      kind: "normal",
      items: [
        { kind: "transport", ref: "K4DK900231" },
        { kind: "transport", ref: "K4DK900224" },
        { kind: "transport", ref: "K4DK900240" },
      ],
    });
    expect(made.status).toBe(201);
    await engine.runUntilIdle();
    const r = await call<{ manifestHash: string; stages: Array<{ id: string; status: string }> }>(
      "GET",
      `/v1/releases/${made.body.id}`,
      qa,
    );
    expect(r.body.stages.map((s) => s.id)).toContain("policy-K4P");
    const decision = { stageId: "approve-qa", decision: "approve", manifestHash: r.body.manifestHash };
    const no = await call<{
      error: string;
      code: string;
      details: { decision: string; deny: Array<{ control: string; rule: string; message: string }> };
    }>("POST", `/v1/releases/${made.body.id}/approvals`, qa, decision);
    expect(no.status).toBe(403);
    expect(no.body.code).toBe("policy_denied");
    expect(no.body.details.deny.map((f) => `${f.control}.${f.rule}`)).toEqual(["evidence.missing"]);
    const read = await call<{ allow: boolean; actor: string; input: { approval: { by: { key: string } } } }>(
      "GET",
      `/v1/policies/decisions/${no.body.details.decision}`,
      auditor,
    );
    expect(read.body).toMatchObject({ allow: false, actor: "Sara Lind" });
    expect(read.body.input.approval.by.key).toBe(`user:${qa.userId}`);
    const bad = await call("POST", `/v1/releases/${made.body.id}/approvals`, qa, {
      ...decision,
      evidence: { link: "javascript:alert(1)" },
    });
    expect(bad.status).toBe(400);
    const path = `/v1/releases/${made.body.id}/tests`;
    const suite = await call<{ tests: Array<{ id: string }> }>("GET", path, qa);
    const ids = ["SD-PRICE", "SD-CAMPAIGN", "SD-ORDER", "SD-REPORT", "SD-AUTH", "SD-DISCOUNT", "SD-LIMIT"];
    expect(suite.body.tests.map((t) => t.id)).toEqual(ids.sort());
    const upload = {
      releaseId: made.body.id,
      manifestHash: r.body.manifestHash,
      format: "csv",
      source: "test,result\nSD-PRICE,failed",
    };
    const post = "/v1/test-evidence";
    expect((await call("POST", post, auditor, upload)).status).toBe(403);
    expect((await call("POST", post, qa, { ...upload, manifestHash: "0".repeat(64) })).status).toBe(409);
    expect((await call("POST", post, qa, { ...upload, source: "test,result\nOTHER,passed" })).status).toBe(
      400,
    );
    const failed = await call<{ id: string }>("POST", post, qa, upload);
    expect(failed.status).toBe(200);
    expect((await call("POST", post, qa, upload)).body).toEqual(failed.body);
    const approve = `/v1/releases/${made.body.id}/approvals`;
    expect(
      (await call("POST", approve, qa, { ...decision, evidence: { reportId: failed.body.id } })).status,
    ).toBe(403);
    expect(
      (
        await call("POST", approve, qa, {
          ...decision,
          evidence: { runs: ids.map((test) => ({ test, result: "passed" })) },
        })
      ).status,
    ).toBe(409);
    const good = {
      ...upload,
      format: "junit",
      source: "<testsuite>" + ids.map((id) => `<testcase name="${id}"/>`).join("") + "</testsuite>",
    };
    expect((await call("POST", post, qa, good)).status).toBe(409);
    const report = await call<{ id: string; revision: number }>("POST", post, qa, { ...good, revision: 1 });
    expect(report.body.revision).toBe(2);
    expect(
      (await call("POST", approve, qa, { ...decision, evidence: { reportId: failed.body.id } })).status,
    ).toBe(409);
    clock.advance(60_000);
    const ok = await call<{ approvalId: string; policy: { decision: string } }>(
      "POST",
      `/v1/releases/${made.body.id}/approvals`,
      qa,
      { ...decision, evidence: { reportId: report.body.id } },
    );
    expect(ok.status).toBe(201);
    expect((await call("POST", post, qa, { ...upload, revision: 2 })).status).toBe(409);
    expect(ok.body.policy.decision).toMatch(/^[0-9a-f-]{36}$/);
    const list = await call<{ decisions: Array<{ allow: boolean }> }>(
      "GET",
      `/v1/policies/decisions?releaseId=${made.body.id}`,
      auditor,
    );
    expect(list.body.decisions.map((d) => d.allow)).toEqual([true, false, false]);
    releaseId = made.body.id;
    manifestHash = r.body.manifestHash;
  });
});

describe("a CAB approval signed with a passkey", () => {
  it("says what each stage needs, signs the manifest and counts once", async () => {
    await engine.runUntilIdle();
    const r = await call<{ needs: Record<string, { signature: string | null; evidence: string | null }> }>(
      "GET",
      `/v1/releases/${releaseId}`,
      cab,
    );
    expect(r.body.needs).toEqual({
      "approve-qa": { signature: null, evidence: "required" },
      "approve-cab": { signature: "required", evidence: null },
    });
    const none = await call<{ code: string }>("POST", `/v1/releases/${releaseId}/approvals/options`, cab, {
      stageId: "approve-cab",
    });
    expect([none.status, none.body.code]).toEqual([409, "no_passkey"]);
    const key = fakePasskey();
    await registerPasskey(h.t.db, cab.userId, key);
    const opts = await call<{ options: { challenge: string; allowCredentials: Array<{ id: string }> } }>(
      "POST",
      `/v1/releases/${releaseId}/approvals/options`,
      cab,
      { stageId: "approve-cab" },
    );
    expect(opts.status).toBe(200);
    expect(opts.body.options.challenge).toBe(Buffer.from(manifestHash, "hex").toString("base64url"));
    expect(opts.body.options.allowCredentials.map((c) => c.id)).toEqual([key.credentialID]);
    const token = await h.token(ws, admin.userId, ["releases:read"]);
    expect(
      (await call("POST", `/v1/releases/${releaseId}/approvals/options`, token, { stageId: "approve-cab" }))
        .status,
    ).toBe(403);
    const unsigned = await call<{ code: string }>("POST", `/v1/releases/${releaseId}/approvals`, cab, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash,
    });
    expect([unsigned.status, unsigned.body.code]).toEqual([403, "policy_denied"]);
    clock.advance(60_000);
    const signed = await call<{ approvalId: string }>("POST", `/v1/releases/${releaseId}/approvals`, cab, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash,
      assertion: key.sign(opts.body.options.challenge),
    });
    expect(signed.status).toBe(201);
    await engine.runUntilIdle();
    const after = await call<{
      approvals: Array<{ stageId: string; signed: boolean }>;
      stages: Array<{ id: string; status: string }>;
    }>("GET", `/v1/releases/${releaseId}`, auditor);
    expect(after.body.approvals.find((a) => a.stageId === "approve-cab")?.signed).toBe(true);
    expect(after.body.stages.find((s) => s.id === "policy-K4P")?.status).toBe("passed");
  });
});

describe("the auditor's evidence pack", () => {
  it("is built by someone who reads the audit log, signed, listed, checked and downloaded", async () => {
    const no = await call("POST", `/v1/releases/${releaseId}/evidence-packs`, qa);
    expect(no.status).toBe(403);
    const made = await call<{ id: string; keyId: string; files: Array<{ path: string }> }>(
      "POST",
      `/v1/releases/${releaseId}/evidence-packs`,
      auditor,
    );
    expect(made.status).toBe(201);
    expect(made.body.keyId).toBe(vault.key.id);
    expect(made.body.files.map((f) => f.path)).toEqual([
      "evidence.json",
      "evidence.pdf",
      "verify.mjs",
      "VERIFY.md",
      "public-key.pem",
    ]);
    const list = await call<{ packs: Array<{ id: string }> }>(
      "GET",
      `/v1/releases/${releaseId}/evidence-packs`,
      auditor,
    );
    expect(list.body.packs.map((p) => p.id)).toEqual([made.body.id]);
    const read = await call<{ check: { ok: boolean; trusted: boolean } }>(
      "GET",
      `/v1/evidence-packs/${made.body.id}`,
      auditor,
    );
    expect(read.body.check).toMatchObject({ ok: true, trusted: true });

    const bundle = await h.req("GET", `/v1/evidence-packs/${made.body.id}/bundle`, { as: auditor });
    expect(bundle.headers.get("content-type")).toBe("application/zip");
    expect(bundle.headers.get("content-disposition")).toMatch(
      /^attachment; filename="triage-evidence-[0-9a-f]{8}-[0-9a-f]{12}\.zip"$/,
    );
    const files = unzip(new Uint8Array(await bundle.arrayBuffer()));
    expect([...files.keys()]).toContain("manifest.sig");
    const pdf = await h.req("GET", `/v1/evidence-packs/${made.body.id}/files/evidence.pdf`, { as: auditor });
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toMatch(/^inline; /);
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe("%PDF-");
    expect(
      (await h.req("GET", `/v1/evidence-packs/${made.body.id}/files/secrets.txt`, { as: auditor })).status,
    ).toBe(400);

    const ev = await call<{ kind: string; approvals: Array<{ stageId: string; passkey: unknown }> }>(
      "GET",
      `/v1/releases/${releaseId}/evidence`,
      auditor,
    );
    expect(ev.body.kind).toBe("triage.release-evidence/v2");
    expect(ev.body.approvals.find((a) => a.stageId === "approve-cab")?.passkey).toMatchObject({
      rpID: "localhost",
    });
  });
});
