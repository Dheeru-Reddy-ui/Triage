/**
 * Evidence pack v2 (plan P9): a release's evidence as one bundle an auditor checks without TRiage.
 *
 *   evidence.json   the record: the release, its manifest, stages, approvals with their passkey
 *                   assertions and the passkeys' public keys, the policy's decisions with what they
 *                   were told, overrides, deploys, and the release's audit events with Merkle proofs
 *   evidence.pdf    the same, to read
 *   verify.mjs      checks everything with Node and nothing else
 *   VERIFY.md       how, and how to check by hand with OpenSSL
 *   public-key.pem  TRiage's Ed25519 key
 *   manifest.json   every file above with its SHA-256; manifest.sig is TRiage's signature over it
 *
 * A pack is stored (evidence_packs) and its making is in the audit log; a stored pack can be checked
 * again later against the keys TRiage trusts.
 */
import { createHash } from "node:crypto";
import { appendAudit, type Db, schema, type Tx, withWorkspace } from "@triage/db";
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { ServiceError } from "../errors";
import type { PolicyFindingView } from "../releases/service";
import { type Actor, type ReleaseContext, releaseEvidence } from "../releases/service";
import { type AuditVault, eventsBetween } from "./anchors";
import { renderEvidencePdf } from "./evidence-pdf";
import { fromHex, inclusionProof, toHex } from "./merkle";
import { b64, fromB64, publicKeyPem, verifySignature } from "./signing";
import { VERIFY_SCRIPT } from "./verify-evidence.generated";
import { unzip, zip } from "./zip";

const { approvals, auditAnchors, auditEvents, evidencePacks, policyDecisions, workspaces } = schema;

export const EVIDENCE_KIND = "triage.release-evidence/v2" as const;
export const PACK_KIND = "triage.evidence-pack/v1" as const;

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

/** An approval's passkey signature, as an auditor checks it. */
export interface PasskeyProof {
  credential: string;
  /** The passkey's COSE public key (base64), as registered. */
  publicKey: string;
  counter: number;
  userVerified: boolean;
  rpID: string;
  origin: string;
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string };
}

export interface AnchorProof {
  day: string;
  index: number;
  size: number;
  path: string[];
  root: string;
  /** The anchor's signed statement (canonical JSON) and TRiage's signature over it (base64). */
  statement: string;
  signature: string;
  rekorUuid: string | null;
}

function passkeyOf(assertion: unknown): PasskeyProof | null {
  const a = assertion as {
    verified?: boolean;
    credential?: string;
    publicKey?: string;
    counter?: number;
    userVerified?: boolean;
    rpID?: string;
    origin?: string;
    response?: { response?: PasskeyProof["response"] };
  } | null;
  if (!a?.verified || !a.credential || !a.publicKey || !a.response?.response) return null;
  const r = a.response.response;
  return {
    credential: a.credential,
    publicKey: a.publicKey,
    counter: a.counter ?? 0,
    userVerified: a.userVerified ?? false,
    rpID: a.rpID ?? "",
    origin: a.origin ?? "",
    response: {
      clientDataJSON: r.clientDataJSON,
      authenticatorData: r.authenticatorData,
      signature: r.signature,
      ...(r.userHandle ? { userHandle: r.userHandle } : {}),
    },
  };
}

/** Merkle proofs for the events anchors cover, each anchor's tree built once. */
async function proofsFor(tx: Tx, workspaceId: string, seqs: number[]): Promise<Map<number, AnchorProof>> {
  const out = new Map<number, AnchorProof>();
  if (seqs.length === 0) return out;
  const lo = Math.min(...seqs);
  const hi = Math.max(...seqs);
  const anchors = await tx
    .select()
    .from(auditAnchors)
    .where(
      and(
        eq(auditAnchors.workspaceId, workspaceId),
        lte(auditAnchors.fromSeq, hi),
        gte(auditAnchors.toSeq, lo),
      ),
    )
    .orderBy(asc(auditAnchors.fromSeq));
  for (const a of anchors) {
    const mine = seqs.filter((s) => s >= a.fromSeq && s <= a.toSeq);
    if (mine.length === 0) continue;
    const leaves = (await eventsBetween(tx, workspaceId, a.fromSeq, a.toSeq)).map((x) => fromHex(x.hash));
    for (const s of mine)
      out.set(s, {
        day: a.day,
        index: s - a.fromSeq,
        size: leaves.length,
        path: inclusionProof(leaves, s - a.fromSeq).map(toHex),
        root: a.merkleRoot,
        statement: a.statement,
        signature: a.signature,
        rekorUuid: a.rekorUuid,
      });
  }
  return out;
}

/** The evidence document (v2): v1's record plus signatures, policy decisions and audit proofs. */
export async function evidenceDocument(
  c: ReleaseContext,
  vault: AuditVault,
  workspaceId: string,
  releaseId: string,
) {
  const base = await releaseEvidence(c, workspaceId, releaseId);
  const more = await withWorkspace(c.db, workspaceId, async (tx) => {
    const [ws] = await tx
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    const signed = await tx
      .select({ id: approvals.id, assertion: approvals.assertion })
      .from(approvals)
      .where(eq(approvals.releaseId, releaseId));
    const decisions = await tx
      .select()
      .from(policyDecisions)
      .where(eq(policyDecisions.releaseId, releaseId))
      .orderBy(asc(policyDecisions.createdAt), asc(policyDecisions.id));
    const events = await tx
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.subjectType, "release"),
          eq(auditEvents.subjectId, releaseId),
        ),
      )
      .orderBy(asc(auditEvents.seq));
    const proofs = await proofsFor(
      tx,
      workspaceId,
      events.map((e) => e.seq),
    );
    return { name: ws?.name ?? null, signed, decisions, events, proofs };
  });
  const assertions = new Map(more.signed.map((a) => [a.id, a.assertion]));
  return {
    ...base,
    kind: EVIDENCE_KIND,
    workspace: { id: workspaceId, name: more.name },
    approvals: base.approvals.map((a) => ({ ...a, passkey: passkeyOf(assertions.get(a.id)) })),
    policy: {
      decisions: more.decisions.map((d) => ({
        id: d.id,
        point: d.point,
        stageId: d.stageId,
        actor: d.actorName,
        allow: d.allow,
        deny: d.deny as PolicyFindingView[],
        warn: d.warn as PolicyFindingView[],
        packHash: d.packHash,
        inputHash: d.inputHash,
        input: d.input,
        at: d.createdAt.toISOString(),
      })),
    },
    audit: {
      /** The keys anchors may be signed with, by id: TRiage's current key and earlier ones. */
      keys: Object.fromEntries([...vault.trusted].map(([id, key]) => [id, publicKeyPem(key)])),
      events: more.events.map((e) => ({
        seq: e.seq,
        workspaceId: e.workspaceId,
        createdAt: e.createdAt.toISOString(),
        actorType: e.actorType,
        actorId: e.actorId,
        actorName: e.actorName,
        action: e.action,
        subjectType: e.subjectType,
        subjectId: e.subjectId,
        data: e.data,
        prevHash: e.prevHash,
        hash: e.hash,
        proof: more.proofs.get(e.seq) ?? null,
      })),
    },
  };
}

export type EvidenceDocument = Awaited<ReturnType<typeof evidenceDocument>>;

export interface EvidenceContext {
  releases: ReleaseContext;
  vault: AuditVault;
}

export interface PackFile {
  path: string;
  sha256: string;
  bytes: number;
}

export interface EvidencePackView {
  id: string;
  releaseId: string;
  manifestHash: string | null;
  packHash: string;
  keyId: string;
  files: PackFile[];
  bytes: number;
  createdBy: string | null;
  at: string;
}

const viewOf = (r: typeof evidencePacks.$inferSelect): EvidencePackView => ({
  id: r.id,
  releaseId: r.releaseId,
  manifestHash: r.manifestHash,
  packHash: r.packHash,
  keyId: r.keyId,
  files: r.files as PackFile[],
  bytes: r.bytes,
  createdBy: r.createdByName,
  at: r.createdAt.toISOString(),
});

function verifyGuide(doc: EvidenceDocument, keyId: string, at: Date): string {
  const origins = [...new Set(doc.approvals.flatMap((a) => (a.passkey ? [a.passkey.origin] : [])))];
  return `# Checking this evidence pack

This bundle is the evidence for the release "${doc.release.name}" (${doc.release.id}), whose
manifest has the SHA-256 ${doc.manifestHash}. TRiage signed it on ${at.toISOString()} with its
Ed25519 key ${keyId}. Everything in it can be checked without TRiage.

## With Node.js 18 or later

    node verify.mjs

It checks, and prints a line for each check:

1. TRiage's signature over manifest.json, with public-key.pem.
2. Every file against its SHA-256 in manifest.json.
3. That the release manifest in evidence.json hashes to ${doc.manifestHash}. Approvals and deploys name this hash.
4. Each passkey approval: a WebAuthn assertion whose challenge is that hash${origins.length ? `, made at ${origins.join(", ")}` : ""}, with the
   person verified, and signed by the passkey whose public key the approval carries.
5. Each release policy decision's input against the SHA-256 it was recorded with.
6. Each of the release's audit events against its hash, and its Merkle proof to a daily anchor
   that TRiage signed. An anchor with a Rekor entry prints its id for \`rekor-cli get --uuid\`.

It exits with 0 when every check passes.

## By hand, with OpenSSL 3

    base64 -d manifest.sig > manifest.sig.bin
    openssl pkeyutl -verify -pubin -inkey public-key.pem -rawin -in manifest.json -sigfile manifest.sig.bin
    sha256sum evidence.json evidence.pdf verify.mjs VERIFY.md public-key.pem

On Windows, \`certutil -hashfile <file> SHA256\` prints a file's SHA-256. Compare each one with the
files in manifest.json.

## The key

The key id is the first 16 hex characters of the SHA-256 of the raw 32-byte Ed25519 public key.
TRiage serves its current and earlier public keys at /v1/audit/keys.
`;
}

/** Builds, signs, stores and audits a pack of the release's evidence as it is now. */
export async function buildEvidencePack(
  c: EvidenceContext,
  workspaceId: string,
  actor: Actor,
  releaseId: string,
): Promise<EvidencePackView> {
  const at = c.releases.now?.() ?? new Date();
  const doc = await evidenceDocument(c.releases, c.vault, workspaceId, releaseId);
  if (!doc.manifestHash || !doc.manifest)
    throw new ServiceError(409, "the release has no manifest yet: submit it first", "conflict");
  const files = [
    { path: "evidence.json", data: Buffer.from(`${JSON.stringify(doc, null, 2)}\n`) },
    { path: "evidence.pdf", data: await renderEvidencePdf(doc, at) },
    { path: "verify.mjs", data: Buffer.from(VERIFY_SCRIPT) },
    { path: "VERIFY.md", data: Buffer.from(verifyGuide(doc, c.vault.key.id, at)) },
    { path: "public-key.pem", data: Buffer.from(publicKeyPem(c.vault.key.publicKey)) },
  ];
  const listed: PackFile[] = files.map((f) => ({
    path: f.path,
    sha256: sha256(f.data),
    bytes: f.data.length,
  }));
  const manifest = Buffer.from(
    `${JSON.stringify(
      {
        kind: PACK_KIND,
        release: { id: doc.release.id, name: doc.release.name },
        workspace: workspaceId,
        manifestHash: doc.manifestHash,
        createdAt: at.toISOString(),
        createdBy: actor.name,
        files: listed,
        key: { id: c.vault.key.id, algorithm: "Ed25519" },
      },
      null,
      2,
    )}\n`,
  );
  const packHash = sha256(manifest);
  const signature = b64(await c.vault.key.sign(manifest));
  const bundle = zip(
    [
      ...files.map((f) => ({ name: f.path, data: f.data })),
      { name: "manifest.json", data: manifest },
      { name: "manifest.sig", data: Buffer.from(`${signature}\n`) },
    ],
    at,
  );
  return withWorkspace(c.releases.db, workspaceId, async (tx) => {
    const [row] = await tx
      .insert(evidencePacks)
      .values({
        workspaceId,
        releaseId,
        manifestHash: doc.manifestHash,
        packHash,
        signature,
        keyId: c.vault.key.id,
        files: listed,
        bundle,
        bytes: bundle.length,
        createdBy: actor.id,
        createdByName: actor.name,
        createdAt: at,
      })
      .returning();
    if (!row) throw new Error("the evidence pack wasn't stored");
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "evidence.packed",
      subjectType: "release",
      subjectId: releaseId,
      data: { pack: row.id, packHash, key: c.vault.key.id, files: listed.length + 2, bytes: bundle.length },
      at,
    });
    return viewOf(row);
  });
}

export async function listEvidencePacks(db: Db, workspaceId: string, releaseId: string) {
  return withWorkspace(db, workspaceId, async (tx) =>
    (
      await tx
        .select()
        .from(evidencePacks)
        .where(eq(evidencePacks.releaseId, releaseId))
        .orderBy(desc(evidencePacks.createdAt))
        .limit(50)
    ).map(viewOf),
  );
}

async function loadPack(tx: Tx, packId: string) {
  const [row] = await tx.select().from(evidencePacks).where(eq(evidencePacks.id, packId));
  if (!row) throw new ServiceError(404, "no such evidence pack", "not_found");
  return row;
}

export const getEvidencePack = (db: Db, workspaceId: string, packId: string) =>
  withWorkspace(db, workspaceId, async (tx) => viewOf(await loadPack(tx, packId)));

/** The bundle's bytes and a file name for the download. */
export async function evidenceBundle(db: Db, workspaceId: string, packId: string) {
  const row = await withWorkspace(db, workspaceId, (tx) => loadPack(tx, packId));
  return {
    name: `triage-evidence-${row.releaseId.slice(0, 8)}-${row.packHash.slice(0, 12)}.zip`,
    data: Buffer.from(row.bundle),
  };
}

const TYPES: Record<string, string> = {
  "evidence.json": "application/json",
  "manifest.json": "application/json",
  "evidence.pdf": "application/pdf",
  "verify.mjs": "text/javascript; charset=utf-8",
  "VERIFY.md": "text/markdown; charset=utf-8",
  "public-key.pem": "application/x-pem-file",
  "manifest.sig": "text/plain; charset=utf-8",
};

/** One file out of a stored bundle. */
export async function evidenceFile(db: Db, workspaceId: string, packId: string, name: string) {
  const type = TYPES[name];
  if (!type) throw new ServiceError(404, `a pack has no ${name}`, "not_found");
  const row = await withWorkspace(db, workspaceId, (tx) => loadPack(tx, packId));
  const data = unzip(row.bundle).get(name);
  if (!data) throw new ServiceError(404, `this pack has no ${name}`, "not_found");
  return { name, type, data, releaseId: row.releaseId };
}

export interface PackCheck {
  ok: boolean;
  keyId: string;
  trusted: boolean;
  signatureValid: boolean;
  packHashMatches: boolean;
  files: Array<{ path: string; ok: boolean }>;
}

/** A stored pack, checked again: TRiage's signature with a key it trusts, and every file's hash. */
export async function checkEvidencePack(
  db: Db,
  vault: AuditVault,
  workspaceId: string,
  packId: string,
): Promise<PackCheck> {
  const row = await withWorkspace(db, workspaceId, (tx) => loadPack(tx, packId));
  const files = unzip(row.bundle);
  const manifest = files.get("manifest.json");
  const sig = files.get("manifest.sig")?.toString("utf8").trim();
  const key = vault.trusted.get(row.keyId);
  const signatureValid = Boolean(
    manifest && sig && key && (await verifySignature(fromB64(sig), manifest, key)),
  );
  const listed = manifest
    ? ((JSON.parse(manifest.toString("utf8")) as { files?: PackFile[] }).files ?? [])
    : [];
  const checks = listed.map((f) => {
    const data = files.get(f.path);
    return { path: f.path, ok: Boolean(data && data.length === f.bytes && sha256(data) === f.sha256) };
  });
  const packHashMatches = Boolean(manifest && sha256(manifest) === row.packHash);
  return {
    ok: signatureValid && packHashMatches && checks.length > 0 && checks.every((x) => x.ok),
    keyId: row.keyId,
    trusted: key !== undefined,
    signatureValid,
    packHashMatches,
    files: checks,
  };
}
