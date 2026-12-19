/**
 * The audit log's integrity (plan P9, ADR-024): Merkle trees and proofs (RFC 6962's test vectors and
 * a real entry's proof from Sigstore's public Rekor log), Ed25519 signatures that openssl-compatible
 * tools accept, and the daily anchors, against a database where someone edits the log.
 */
import { createPublicKey, generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { appendAudit, eventHash, schema, verifyAudit, withWorkspace } from "@triage/db";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { type TestPlatform, testPlatform } from "../src/testing";
import {
  type AuditVault,
  anchorAll,
  anchorWorkspace,
  checkAnchors,
  checkRekorEntry,
  EMPTY_ROOT,
  eventProof,
  fromHex,
  inclusionProof,
  logKey,
  merkleRoot,
  parseEntry,
  publicKeyPem,
  rekorV1,
  rootFromProof,
  signingKeyFromSeed,
  toHex,
  trustedKeys,
  verifyCheckpoint,
  verifyInclusion,
  verifySignature,
  verifyVault,
} from "../src/vault/index";
import { type FakeRekor, fakeRekor } from "./support/fake-rekor";

describe("Merkle trees (RFC 6962)", () => {
  // Certificate Transparency's reference inputs and tree heads for sizes 1 to 8.
  const LEAVES = [
    "",
    "00",
    "10",
    "2021",
    "3031",
    "40414243",
    "5051525354555657",
    "606162636465666768696a6b6c6d6e6f",
  ].map(fromHex);
  const ROOTS = [
    "6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d",
    "fac54203e7cc696cf0dfcb42c92a1d9dbaf70ad9e621f4bd8d98662f00e3c125",
    "aeb6bcfe274b70a14fb067a5e5578264db0fa9b51af5e0ba159158f329e06e77",
    "d37ee418976dd95753c1c73862b9398fa2a2cf9b4ff0fdfe8b30cd95209614b7",
    "4e3bbb1f7b478dcfe71fb631631519a3bca12c9aefca1612bfce4c13a86264d4",
    "76e67dadbcdf1e10e1b74ddc608abd2f98dfb16fbce75277b5232a127f2087ef",
    "ddb89be403809e325750d3d263cd78929c2942b7942a34b77e122c9594a74c8c",
    "5dc9da79a70659a9ad559cb701ded9a2ab9d823aad2f4960cfe370eff4604328",
  ];

  it("gives the reference tree heads, and SHA-256 of nothing for no leaves", () => {
    expect(ROOTS.map((_, n) => toHex(merkleRoot(LEAVES.slice(0, n + 1))))).toEqual(ROOTS);
    expect(toHex(merkleRoot([]))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(toHex(EMPTY_ROOT)).toBe(toHex(merkleRoot([])));
  });

  it("gives the reference audit paths", () => {
    expect(inclusionProof(LEAVES, 0).map(toHex)).toEqual([
      "96a296d224f285c67bee93c30f8a309157f0daa35dc5b87e410b78630a09cfc7",
      "5f083f0a1a33ca076a95279832580db3e0ef4584bdff1f54c8a360f50de3031e",
      "6b47aaf29ee3c2af9af889bc1fb9254dabd31177f16232dd6aab035ca39bf6e4",
    ]);
    expect(inclusionProof(LEAVES, 5).map(toHex)).toEqual([
      "bc1a0643b12e4d2d7c77918f44e0f4f79a838b6cf9ec5b5c283e1f4d88599e6b",
      "ca854ea128ed050b41b35ffc1b87b8eb2bde461e9e3b5596ece6b9d5975a0ae0",
      "d37ee418976dd95753c1c73862b9398fa2a2cf9b4ff0fdfe8b30cd95209614b7",
    ]);
    expect(inclusionProof(LEAVES.slice(0, 3), 2).map(toHex)).toEqual([ROOTS[1]]);
    expect(inclusionProof(LEAVES.slice(0, 1), 0)).toEqual([]);
  });

  it("proves every leaf of every tree up to 33 leaves, and nothing else", () => {
    const leaves = Array.from({ length: 33 }, () => new Uint8Array(randomBytes(32)));
    for (let n = 1; n <= leaves.length; n++) {
      const tree = leaves.slice(0, n);
      const root = toHex(merkleRoot(tree));
      for (let i = 0; i < n; i++) {
        const path = inclusionProof(tree, i);
        expect(toHex(rootFromProof(tree[i] as Uint8Array, i, n, path))).toBe(root);
        if (path.length > 0) {
          const bent = path.map((p, j) =>
            j === path.length - 1 ? Uint8Array.from(p, (b, k) => (k === 0 ? b ^ 1 : b)) : p,
          );
          expect(toHex(rootFromProof(tree[i] as Uint8Array, i, n, bent))).not.toBe(root);
          expect(() => rootFromProof(tree[i] as Uint8Array, i, n, path.slice(1))).toThrow(/shorter/);
        }
        if (n > 1) {
          const other = (i + 1) % n;
          let wrong: string;
          try {
            wrong = toHex(rootFromProof(tree[i] as Uint8Array, other, n, path));
          } catch {
            wrong = "threw";
          }
          expect(wrong).not.toBe(root);
        }
      }
    }
    expect(() => rootFromProof(leaves[0] as Uint8Array, 3, 3, [])).toThrow(RangeError);
  });
});

describe("a real Rekor entry (rekor.sigstore.dev, log index 100,000,000)", () => {
  const fx = JSON.parse(readFileSync(new URL("./fixtures/rekor-entry.json", import.meta.url), "utf8")) as {
    uuid: string;
    leafHash: string;
    inclusionProof: {
      logIndex: number;
      treeSize: number;
      rootHash: string;
      hashes: string[];
      checkpoint: string;
    };
    publicKey: string;
  };
  const p = fx.inclusionProof;

  it("verifies its inclusion proof up to the log's signed checkpoint", () => {
    expect(fx.uuid.endsWith(fx.leafHash)).toBe(true);
    expect(p.logIndex).toBeGreaterThan(2 ** 26);
    expect(verifyInclusion(fromHex(fx.leafHash), p)).toEqual({ ok: true });
    const key = logKey(fx.publicKey);
    expect(verifyCheckpoint(p.checkpoint, key)).toEqual({
      ok: true,
      checkpoint: { origin: "rekor.sigstore.dev - 2605736670972794746", size: p.treeSize, root: p.rootHash },
    });
  });

  it("refuses the proof with one hash changed or another index, and the checkpoint edited or under another key", () => {
    const bent = {
      ...p,
      hashes: p.hashes.map((h, i) => (i === 7 ? `${h[0] === "0" ? "1" : "0"}${h.slice(1)}` : h)),
    };
    expect(verifyInclusion(fromHex(fx.leafHash), bent).ok).toBe(false);
    expect(verifyInclusion(fromHex(fx.leafHash), { ...p, logIndex: p.logIndex + 1 }).ok).toBe(false);
    const key = logKey(fx.publicKey);
    expect(verifyCheckpoint(p.checkpoint.replace(`\n${p.treeSize}\n`, `\n${p.treeSize + 1}\n`), key).ok).toBe(
      false,
    );
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey;
    expect(verifyCheckpoint(p.checkpoint, other).ok).toBe(false);
  });
});

describe("TRiage's signing key", () => {
  it("is Ed25519 (RFC 8032's first test vector)", async () => {
    const key = await signingKeyFromSeed(
      fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"),
    );
    expect(toHex(key.publicKey)).toBe("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    expect(toHex(await key.sign(new Uint8Array()))).toBe(
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    );
  });

  it("signs what openssl-style tools verify with its PEM key, and nothing else", async () => {
    const key = await signingKeyFromSeed(new Uint8Array(32).fill(7));
    const message = new TextEncoder().encode('{"kind":"triage.audit-anchor/v1"}');
    const signature = await key.sign(message);
    const pem = createPublicKey(publicKeyPem(key.publicKey));
    expect(pem.asymmetricKeyType).toBe("ed25519");
    expect(verify(null, message, pem, signature)).toBe(true);
    expect(await verifySignature(signature, message, key.publicKey)).toBe(true);
    expect(await verifySignature(signature, new TextEncoder().encode("{}"), key.publicKey)).toBe(false);
  });

  it("trusts earlier keys only when they are named", async () => {
    const now = await signingKeyFromSeed(new Uint8Array(32).fill(1));
    const before = await signingKeyFromSeed(new Uint8Array(32).fill(2));
    expect([...trustedKeys(now).keys()]).toEqual([now.id]);
    const both = trustedKeys(now, ` ${Buffer.from(before.publicKey).toString("base64")} ,`);
    expect([...both.keys()]).toEqual([now.id, before.id]);
    expect(() => trustedKeys(now, "c2hvcnQ=")).toThrow(/32-byte/);
  });
});

describe("daily anchors", () => {
  let t: TestPlatform;
  let vault: AuditVault;
  let rekor: FakeRekor;
  let n = 0;
  const day = (d: number, h = 10, m = 0) => new Date(Date.UTC(2026, 11, d, h, m));

  /** A workspace with `first` events on Dec 14 and `second` on Dec 15, anchored each evening. */
  async function seeded(first = 5, second = 3) {
    const u = await t.signUp(`owner${++n}@acme.test`, "Lena Brandt");
    const { workspaceId } = await t.createOrg(u, `Acme ${n}`);
    const append = (count: number, at: Date) =>
      withWorkspace(t.db, workspaceId, async (tx) => {
        for (let i = 0; i < count; i++)
          await appendAudit(tx, workspaceId, {
            actorType: "user",
            actorId: u.userId,
            actorName: "Lena Brandt",
            action: "release.approved",
            subjectType: "release",
            subjectId: `r-${i}`,
            data: { stage: "approve-cab", i },
            at,
          });
      });
    await append(first, day(14));
    const a1 = await anchorWorkspace(t.db, workspaceId, vault, day(14, 23));
    await append(second, day(15));
    const a2 = await anchorWorkspace(t.db, workspaceId, vault, day(15, 23));
    if (!a1 || !a2) throw new Error("not anchored");
    return { ws: workspaceId, a1, a2 };
  }

  const superuser = (q: string, params: unknown[]) => t.asSuperuser((raw) => raw.query(q, params));
  const verified = (ws: string, v: AuditVault = vault) =>
    withWorkspace(t.db, ws, (tx) => verifyVault(tx, ws, v));

  beforeAll(async () => {
    t = await testPlatform();
    const key = await signingKeyFromSeed(new Uint8Array(randomBytes(32)));
    rekor = fakeRekor(() => day(15, 23).getTime());
    vault = {
      key,
      trusted: trustedKeys(key),
      rekor: rekorV1("https://rekor.test", rekor.fetch),
      rekorKey: rekor.publicKey,
    };
  }, 60_000);

  it("anchors each day's new events once, links the next day's to it, and proves every event", async () => {
    const { ws, a1, a2 } = await seeded();
    expect(a1).toMatchObject({ day: "2026-12-14", fromSeq: 1, previousRoot: null });
    expect(a2).toMatchObject({ day: "2026-12-15", fromSeq: a1.toSeq + 1, previousRoot: a1.merkleRoot });
    expect(await anchorWorkspace(t.db, ws, vault, day(15, 23, 30))).toBeNull();

    const v = await verified(ws);
    expect(v.ok).toBe(true);
    expect(v.chain.ok).toBe(true);
    expect(
      v.anchors.map((a) => [
        a.day,
        a.ok,
        a.rekor?.matches,
        a.rekor?.included,
        a.rekor?.checkpoint,
        a.rekor?.set,
      ]),
    ).toEqual([
      ["2026-12-14", true, true, true, "verified", "verified"],
      ["2026-12-15", true, true, true, "verified", "verified"],
    ]);
    // The second anchor's own audit events wait for the next day's.
    expect(v.unanchored).toMatchObject({ from: a2.toSeq + 1 });
    for (let seq = 1; seq <= a2.toSeq; seq++) {
      const proof = await withWorkspace(t.db, ws, (tx) => eventProof(tx, ws, seq));
      expect(proof).toMatchObject({ seq, anchored: true, holds: true });
      expect(proof?.path?.length).toBeLessThanOrEqual(Math.ceil(Math.log2(proof?.size ?? 1)));
    }
    expect(await withWorkspace(t.db, ws, (tx) => eventProof(tx, ws, a2.toSeq + 1))).toMatchObject({
      anchored: false,
    });
  });

  it("editing one audit row makes verification fail at that row", async () => {
    const { ws, a1 } = await seeded();
    const target = a1.toSeq - 1;
    await superuser(
      `UPDATE audit_events SET data = '{"stage":"approve-qa"}' WHERE workspace_id = $1 AND seq = $2`,
      [ws, target],
    );
    const v = await verified(ws);
    expect(v.ok).toBe(false);
    expect(v.chain).toMatchObject({
      ok: false,
      brokenAt: target,
      reason: "event changed after it was written",
    });
  });

  it("an edit hidden by re-hashing the chain after it still fails at the anchor that covers it", async () => {
    const { ws, a1, a2 } = await seeded();
    const target = a1.fromSeq + 2;
    await superuser(
      `UPDATE audit_events SET data = '{"stage":"skipped"}' WHERE workspace_id = $1 AND seq = $2`,
      [ws, target],
    );
    // The attacker recomputes every hash from the edited row on, and moves the chain's head.
    const rows = (
      (await superuser(
        `SELECT id, workspace_id, seq::int AS seq, created_at, actor_type, actor_id, actor_name, action,
                subject_type, subject_id, data, prev_hash FROM audit_events WHERE workspace_id = $1 ORDER BY seq`,
        [ws],
      )) as { rows: Array<Record<string, unknown>> }
    ).rows;
    let previous = "";
    for (const r of rows) {
      const seq = r.seq as number;
      if (seq < target) {
        previous = eventHash(String(r.prev_hash), {
          workspaceId: ws,
          seq,
          createdAt: r.created_at as Date,
          actorType: String(r.actor_type),
          actorId: (r.actor_id as string | null) ?? null,
          actorName: (r.actor_name as string | null) ?? null,
          action: String(r.action),
          subjectType: (r.subject_type as string | null) ?? null,
          subjectId: (r.subject_id as string | null) ?? null,
          data: r.data,
        });
        continue;
      }
      const hash = eventHash(previous, {
        workspaceId: ws,
        seq,
        createdAt: r.created_at as Date,
        actorType: String(r.actor_type),
        actorId: (r.actor_id as string | null) ?? null,
        actorName: (r.actor_name as string | null) ?? null,
        action: String(r.action),
        subjectType: (r.subject_type as string | null) ?? null,
        subjectId: (r.subject_id as string | null) ?? null,
        data: r.data,
      });
      await superuser(
        "UPDATE audit_events SET prev_hash = $1, hash = $2 WHERE workspace_id = $3 AND seq = $4",
        [previous, hash, ws, seq],
      );
      previous = hash;
    }
    await superuser("UPDATE audit_heads SET hash = $1 WHERE workspace_id = $2", [previous, ws]);

    const v = await verified(ws);
    expect(v.chain.ok).toBe(true);
    expect(v.ok).toBe(false);
    const [first, second] = v.anchors;
    expect(first).toMatchObject({ eventsMatch: false, signatureValid: true, ok: false });
    expect(first?.problems[0]).toBe(
      `events ${a1.fromSeq}–${a1.toSeq} no longer hash to the root signed on 2026-12-14`,
    );
    // Every later anchor's head moved too.
    expect(second).toMatchObject({ eventsMatch: false, ok: false });
    expect(second?.problems[0]).toContain(`events ${a2.fromSeq}–${a2.toSeq}`);
    expect(await withWorkspace(t.db, ws, (tx) => eventProof(tx, ws, target))).toMatchObject({ holds: false });
  });

  it("an anchor whose row was edited, or signed by a key no longer trusted, fails", async () => {
    const { ws, a2 } = await seeded();
    await superuser("UPDATE audit_anchors SET count = count + 1 WHERE id = $1", [a2.id]);
    let v = await verified(ws);
    expect(v.anchors[1]).toMatchObject({ statementMatches: false, ok: false });
    const stranger = await signingKeyFromSeed(new Uint8Array(32).fill(9));
    v = await verified(ws, { ...vault, trusted: trustedKeys(stranger) });
    expect(v.anchors[0]).toMatchObject({ signatureValid: false, ok: false });
    expect(v.anchors[0]?.problems).toContain(
      `it was signed with key ${vault.key.id}, which isn't trusted here`,
    );
  });

  it("the app can't rewrite an anchor, only fill in its Rekor entry", async () => {
    const { ws, a1 } = await seeded(1, 1);
    const edit = withWorkspace(t.db, ws, (tx) =>
      tx.update(schema.auditAnchors).set({ merkleRoot: "00" }).where(eq(schema.auditAnchors.id, a1.id)),
    );
    await expect(edit).rejects.toThrow();
    const remove = withWorkspace(t.db, ws, (tx) =>
      tx.delete(schema.auditAnchors).where(eq(schema.auditAnchors.id, a1.id)),
    );
    await expect(remove).rejects.toThrow();
    await withWorkspace(t.db, ws, (tx) =>
      tx.update(schema.auditAnchors).set({ rekorError: "x" }).where(eq(schema.auditAnchors.id, a1.id)),
    );
  });

  it("keeps Rekor's failure on the anchor and records it on a later run; demo workspaces stay local", async () => {
    const u = await t.signUp(`owner${++n}@acme.test`, "Lena Brandt");
    const { workspaceId: ws } = await t.createOrg(u, `Acme ${n}`);
    const demo = await t.signUp(`owner${++n}@acme.test`, "Visitor");
    const { workspaceId: demoWs } = await t.createOrg(demo, `Demo ${n}`);
    await superuser("UPDATE workspaces SET demo = true WHERE id = $1", [demoWs]);
    for (const w of [ws, demoWs])
      await withWorkspace(t.db, w, (tx) =>
        appendAudit(tx, w, { actorType: "system", action: "release.created", at: day(16) }),
      );
    const before = rekor.requests;
    rekor.failWith = 503;
    try {
      const down = await anchorWorkspace(t.db, ws, vault, day(16, 23));
      expect(down).toMatchObject({ rekorUuid: null });
      expect(down?.rekorError).toContain("Rekor answered 503");
      expect(await anchorWorkspace(t.db, demoWs, vault, day(16, 23))).toMatchObject({
        rekorUuid: null,
        rekorError: null,
      });
      expect(rekor.requests).toBe(before + 1);
    } finally {
      rekor.failWith = null;
    }

    const run = await anchorAll(t.db, vault, day(16, 23, 30));
    expect(run.recorded).toBeGreaterThanOrEqual(1);
    const [row] = await withWorkspace(t.db, ws, (tx) =>
      tx.select().from(schema.auditAnchors).where(eq(schema.auditAnchors.workspaceId, ws)),
    );
    expect(row?.rekorUuid).toMatch(/^[0-9a-f]{80}$/);
    const checks = await withWorkspace(t.db, ws, (tx) => checkAnchors(tx, ws, vault));
    expect(checks[0]?.rekor).toMatchObject({
      matches: true,
      included: true,
      checkpoint: "verified",
      set: "verified",
    });
    // The demo workspace's anchor was never sent.
    const [demoRow] = await withWorkspace(t.db, demoWs, (tx) => tx.select().from(schema.auditAnchors));
    expect(demoRow?.rekorUuid).toBeNull();
  });

  it("an entry for another statement doesn't match, and the daily run skips what is anchored today", async () => {
    const { ws, a1 } = await seeded(2, 2);
    const raw = await rekor.fetch(`https://rekor.test/api/v1/log/entries/${a1.rekorUuid}`);
    const [uuid, entry] =
      Object.entries((await raw.json()) as Record<string, Parameters<typeof parseEntry>[1]>)[0] ?? [];
    const parsed = parseEntry(String(uuid), entry as Parameters<typeof parseEntry>[1]);
    expect(
      checkRekorEntry(
        parsed,
        { statement: a1.statement, signature: a1.signature, publicKey: vault.key.publicKey },
        rekor.publicKey,
      ),
    ).toMatchObject({ matches: true, included: true });
    const other = checkRekorEntry(parsed, {
      statement: `${a1.statement} `,
      signature: a1.signature,
      publicKey: vault.key.publicKey,
    });
    expect(other.matches).toBe(false);
    const again = await anchorAll(t.db, vault, day(15, 23, 45));
    const checks = await withWorkspace(t.db, ws, (tx) => checkAnchors(tx, ws, vault));
    expect(checks).toHaveLength(2);
    expect(again.errors).toEqual([]);
    expect(await withWorkspace(t.db, ws, (tx) => verifyAudit(tx, ws))).toMatchObject({ ok: true });
  });
});
