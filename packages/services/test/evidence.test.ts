/**
 * Evidence pack v2 (plan P9): a release taken through the policy, a passkey-signed approval, a
 * deploy outside the window and a rollback; its audit anchored halfway. The pack is signed and
 * stored, and the verify.mjs it carries checks it with plain Node in a folder of its own: every
 * check passes, and each kind of tampering fails the check that should catch it.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LandscapeIndex } from "@triage/core";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { Engine, TestClock } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type Actor,
  type AuditVault,
  anchorWorkspace,
  buildEvidencePack,
  checkEvidencePack,
  createPolicyEngine,
  createRelease,
  decide,
  type EvidencePackView,
  evidenceBundle,
  evidenceFile,
  getRelease,
  linkKey,
  overrideStage,
  PgWorkflowStore,
  type ReleaseContext,
  releaseActivities,
  rollbackRelease,
  ServiceError,
  safe,
  signingKeyFromSeed,
  startDemo,
  trustedKeys,
  unzip,
  zip,
} from "../src/index";
import { fakePasskey, registerPasskey, type TestPlatform, testPlatform } from "../src/testing";
import { VERIFY_SCRIPT } from "../src/vault/verify-evidence.generated";

const idx = new LandscapeIndex(demoLandscape());
const T0 = Date.UTC(2026, 11, 17, 14, 0);
const KEY = linkKey("test-only-auth-secret-0123456789abcdef");
const ITEMS = [
  { kind: "transport" as const, ref: "K4DK900231" },
  { kind: "transport" as const, ref: "K4DK900224" },
];

let t: TestPlatform;
let engine: Engine;
let clock: TestClock;
let c: ReleaseContext;
let vault: AuditVault;
let ws: string;
let releaseId: string;
let pack: EvidencePackView;
let files: Map<string, Buffer>;
const dirs: string[] = [];

/** The unzipped bundle in a folder of its own, with some files swapped. */
function folder(swap: Record<string, Buffer | string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "triage-pack-"));
  dirs.push(dir);
  for (const [name, data] of files) writeFileSync(join(dir, name), swap[name] ?? data);
  return dir;
}

/** Runs the pack's own verify.mjs with Node and nothing else. */
function verifyIn(dir: string): { code: number; out: string } {
  try {
    return { code: 0, out: execFileSync(process.execPath, ["verify.mjs"], { cwd: dir, encoding: "utf8" }) };
  } catch (e) {
    const x = e as { status: number; stdout: string };
    return { code: x.status, out: x.stdout };
  }
}

const failures = (out: string) =>
  out
    .split("\n")
    .filter((l) => l.startsWith("FAIL"))
    .map((l) => l.slice(6));

beforeAll(async () => {
  t = await testPlatform();
  const v = await t.visitor();
  ({ workspaceId: ws } = await startDemo(t, v.headers));
  clock = new TestClock(T0);
  const policy = createPolicyEngine();
  engine = new Engine({
    store: new PgWorkflowStore(t.db),
    workflows: releaseWorkflows,
    activities: releaseActivities({
      db: t.db,
      landscape: () => idx,
      links: { key: KEY, webUrl: "http://localhost:3040" },
      policy,
    }),
    clock,
    owner: "test-worker",
  });
  c = {
    db: t.db,
    landscape: () => idx,
    workflows: {
      start: (r, type, input) => engine.start(r, type, input),
      signal: (r, n, p) => engine.signal(r, n, p),
      history: (r) => engine.history(r),
    },
    now: () => new Date(clock.now()),
    policy,
    webauthn: { rpID: "localhost", origins: ["http://localhost:3040"] },
  };
  const key = await signingKeyFromSeed(new Uint8Array(randomBytes(32)));
  vault = { key, trusted: trustedKeys(key) };
  const as = (name: string, role: string): Actor => ({ type: "demo", id: v.userId, name, role });

  ({ id: releaseId } = await createRelease(c, ws, as("Meera", "release_manager"), {
    name: "Campaign pricing",
    kind: "normal",
    items: ITEMS,
    via: "ui",
  }));
  await engine.runUntilIdle();
  const hash = (await getRelease(t.db, ws, releaseId)).manifestHash ?? "";
  clock.advance(60_000);
  await decide(c, ws, as("Sara", "qa"), releaseId, {
    stageId: "approve-qa",
    decision: "approve",
    manifestHash: hash,
    via: "ui",
    evidence: {
      link: "https://ci.acme.test/runs/4711",
      runs: ["SD-PRICE", "SD-CAMPAIGN", "SD-ORDER", "SD-REPORT", "SD-AUTH", "SD-DISCOUNT", "SD-LIMIT"].map(
        (test) => ({ test, result: "passed" as const }),
      ),
    },
  });
  await engine.runUntilIdle();
  const passkey = fakePasskey();
  await registerPasskey(t.db, v.userId, passkey);
  clock.advance(60_000);
  await decide(c, ws, as("Arjun", "cab"), releaseId, {
    stageId: "approve-cab",
    decision: "approve",
    manifestHash: hash,
    via: "ui",
    comment: "Fine for the campaign → go",
    assertion: passkey.sign(Buffer.from(hash, "hex").toString("base64url")),
  });
  await engine.runUntilIdle();
  clock.advance(60_000);
  await overrideStage(c, ws, as("Meera", "release_manager"), releaseId, {
    stageId: "window-K4P",
    justification: "Stores need the campaign before the weekend",
  });
  await engine.runUntilIdle();
  // The day's anchor covers everything so far; the rollback comes after it.
  clock.advance(60_000);
  await anchorWorkspace(t.db, ws, vault, new Date(clock.now()));
  clock.advance(60_000);
  await rollbackRelease(
    c,
    ws,
    as("Meera", "release_manager"),
    releaseId,
    "Pricing errors reported by two stores",
  );
  await engine.runUntilIdle();
  clock.advance(60_000);
  pack = await buildEvidencePack({ releases: c, vault }, ws, as("Daniel", "auditor"), releaseId);
  files = unzip((await evidenceBundle(t.db, ws, pack.id)).data);
}, 120_000);

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("an evidence pack", () => {
  it("holds the record, the PDF, the verifier, the key, and the signed list of them", () => {
    expect([...files.keys()]).toEqual([
      "evidence.json",
      "evidence.pdf",
      "verify.mjs",
      "VERIFY.md",
      "public-key.pem",
      "manifest.json",
      "manifest.sig",
    ]);
    const manifest = JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "{}");
    expect(manifest).toMatchObject({
      kind: "triage.evidence-pack/v1",
      release: { id: releaseId, name: "Campaign pricing" },
      createdBy: "Daniel",
      key: { id: vault.key.id, algorithm: "Ed25519" },
    });
    expect(manifest.files.map((f: { path: string }) => f.path)).toEqual(pack.files.map((f) => f.path));
    expect(pack).toMatchObject({ releaseId, keyId: vault.key.id, createdBy: "Daniel" });
    expect(files.get("verify.mjs")?.toString("utf8")).toBe(VERIFY_SCRIPT);
    expect(VERIFY_SCRIPT).toBe(
      readFileSync(new URL("../src/vault/verify-evidence.mjs", import.meta.url), "utf8"),
    );
  });

  it("records the approvals' signatures, the policy's decisions and the audit trail with proofs", () => {
    const ev = JSON.parse(files.get("evidence.json")?.toString("utf8") ?? "{}");
    expect(ev.kind).toBe("triage.release-evidence/v2");
    const cab = ev.approvals.find((a: { stageId: string }) => a.stageId === "approve-cab");
    expect(cab.passkey).toMatchObject({
      rpID: "localhost",
      origin: "http://localhost:3040",
      userVerified: true,
    });
    const qa = ev.approvals.find((a: { stageId: string }) => a.stageId === "approve-qa");
    expect(qa).toMatchObject({ passkey: null, evidence: { link: "https://ci.acme.test/runs/4711" } });
    // The test's clock gives the CAB approval and the deploy decision the same time: compare as a set.
    const decisions = ev.policy.decisions.map((d: { point: string; stageId: string; allow: boolean }) =>
      [d.point, d.stageId, d.allow].join(" "),
    );
    expect(decisions.sort()).toEqual([
      "approve approve-cab true",
      "approve approve-qa true",
      "deploy policy-K4P true",
      "override window-K4P true",
    ]);
    const actions = ev.audit.events.map((e: { action: string }) => e.action);
    expect(actions[0]).toBe("release.created");
    expect(actions).toContain("policy.allowed");
    const anchored = ev.audit.events.filter((e: { proof: unknown }) => e.proof);
    const later = ev.audit.events.filter((e: { proof: unknown }) => !e.proof);
    expect(anchored.length).toBeGreaterThan(5);
    expect(later.map((e: { action: string }) => e.action)).toContain("release.rollback_requested");
    expect(Object.keys(ev.audit.keys)).toEqual([vault.key.id]);
  });

  it("checks with its own verify.mjs and plain Node, every check passing", () => {
    const r = verifyIn(folder());
    expect(failures(r.out)).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/All \d+ checks pass\./);
    expect(r.out).toContain("ok    TRiage's Ed25519 signature over manifest.json verifies");
    expect(r.out).toMatch(/ok {4}Arjun's approve of approve-cab: the signature verifies with passkey/);
    expect(r.out).toMatch(
      /ok {4}audit event \d+ \(release.created\) is in the anchor of 2026-12-17, signed by TRiage/,
    );
    expect(r.out).toMatch(/audit event \d+ isn't anchored yet/);
  });

  it("fails the check that should catch each kind of tampering", () => {
    const ev = JSON.parse(files.get("evidence.json")?.toString("utf8") ?? "{}");
    // An approval said to be someone else's: the file no longer matches the signed list.
    const renamed = structuredClone(ev);
    renamed.approvals[0].actor = "Mallory";
    expect(failures(verifyIn(folder({ "evidence.json": JSON.stringify(renamed) })).out)).toEqual([
      "evidence.json matches its SHA-256 in manifest.json",
    ]);
    // A passkey signature swapped, and a policy input and an audit event edited: each check fails.
    const forged = structuredClone(ev);
    const cab = forged.approvals.find((a: { stageId: string }) => a.stageId === "approve-cab");
    cab.passkey.response.signature = qaSignatureOf(cab.passkey.response.signature);
    forged.policy.decisions[0].input.point = "deploy";
    forged.audit.events[0].data.name = "Something else";
    const out = failures(verifyIn(folder({ "evidence.json": JSON.stringify(forged) })).out);
    expect(out).toContain("evidence.json matches its SHA-256 in manifest.json");
    expect(out.some((l) => /Arjun's approve of approve-cab: the signature verifies/.test(l))).toBe(true);
    expect(out.some((l) => l.startsWith("policy decision at approve (approve-qa)"))).toBe(true);
    expect(out.some((l) => /audit event \d+ \(release.created\) hashes as recorded/.test(l))).toBe(true);
    // A forged list of files can't carry TRiage's signature.
    const list = JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "{}");
    list.release.name = "Another release";
    expect(failures(verifyIn(folder({ "manifest.json": JSON.stringify(list) })).out)).toContain(
      "TRiage's Ed25519 signature over manifest.json verifies",
    );
  });

  it("is a PDF of a few pages with the release's title, and text the standard fonts can draw", () => {
    const pdf = files.get("evidence.pdf") ?? Buffer.alloc(0);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const pages = pdf.toString("latin1").match(/\/Type \/Page\b(?!s)/g) ?? [];
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pdf.toString("latin1")).toContain("(Release evidence: Campaign pricing)");
    expect(safe("A → B ≠ C ✓ 🚀 “quoted” …")).toBe("A -> B != C v ? “quoted” …");
  });

  it("can be checked again later against the keys TRiage trusts, and a changed bundle fails", async () => {
    expect(await checkEvidencePack(t.db, vault, ws, pack.id)).toMatchObject({ ok: true, trusted: true });
    const other = await signingKeyFromSeed(new Uint8Array(randomBytes(32)));
    expect(
      await checkEvidencePack(t.db, { key: other, trusted: trustedKeys(other) }, ws, pack.id),
    ).toMatchObject({
      ok: false,
      trusted: false,
    });
    const changed = new Map(files);
    changed.set("evidence.pdf", Buffer.from("%PDF-1.7 not the one that was signed"));
    // Packs are append-only for TRiage's own database role: only the owner can change one.
    const bundle = zip(
      [...changed].map(([name, data]) => ({ name, data })),
      new Date(pack.at),
    );
    await t.asSuperuser((raw) =>
      raw.query("UPDATE evidence_packs SET bundle = $1 WHERE id = $2", [bundle, pack.id]),
    );
    const check = await checkEvidencePack(t.db, vault, ws, pack.id);
    expect(check.ok).toBe(false);
    expect(check.files.filter((f) => !f.ok).map((f) => f.path)).toEqual(["evidence.pdf"]);
    expect((await evidenceFile(t.db, ws, pack.id, "evidence.pdf")).type).toBe("application/pdf");
    await expect(evidenceFile(t.db, ws, pack.id, "../secrets")).rejects.toBeInstanceOf(ServiceError);
  });

  it("is in the audit log", async () => {
    const rows = await withWorkspace(t.db, ws, (tx) =>
      tx
        .select()
        .from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.workspaceId, ws), eq(schema.auditEvents.action, "evidence.packed"))),
    );
    expect(rows.map((r) => [r.actorName, (r.data as { pack: string }).pack])).toEqual([["Daniel", pack.id]]);
  });
});

/** Another valid-looking DER signature: the same bytes with the last one changed. */
function qaSignatureOf(sig: string): string {
  const b = Buffer.from(sig, "base64url");
  b[b.length - 1] = (b[b.length - 1] ?? 0) ^ 0xff;
  return b.toString("base64url");
}
