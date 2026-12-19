/**
 * Sigstore Rekor through an adapter (plan P9, and its note that Rekor's API keeps changing versions):
 * an audit anchor becomes a `rekord` entry (v0.0.1) holding the signed statement, its Ed25519
 * signature and TRiage's public key as PEM. The log answers with the entry's UUID, its index, a signed
 * entry timestamp and an inclusion proof in its tree, which verifies with the same RFC 6962 code as
 * the audit log's own proofs, up to the log's signed checkpoint. Nothing is sent unless
 * TRIAGE_REKOR_ENABLED is true: without it an anchor stays signed locally.
 */
import { createHash, createPublicKey, type KeyObject, verify } from "node:crypto";
import { canonical } from "@triage/db";
import { equalBytes, fromHex, leafHash, rootFromLeafHash, toHex } from "./merkle";
import { b64, publicKeyPem } from "./signing";

export interface RekorProof {
  /** The entry's index in the tree the proof is for (a shard of the log). */
  logIndex: number;
  treeSize: number;
  rootHash: string;
  hashes: string[];
  /** The log's signed note for that tree head. */
  checkpoint?: string | undefined;
}

export interface RekorEntry {
  uuid: string;
  /** The entry's index across the whole log. */
  logIndex: number;
  integratedTime: number;
  logId: string;
  /** The entry as the log canonicalised it (base64): its leaf. */
  body: string;
  /** Signed entry timestamp: the log's promise to include the entry, base64. */
  set: string | null;
  proof: RekorProof | null;
}

export interface Rekor {
  readonly url: string;
  record(statement: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): Promise<RekorEntry>;
  get(uuid: string): Promise<RekorEntry>;
}

export function rekordBody(statement: Uint8Array, signature: Uint8Array, publicKey: Uint8Array) {
  return {
    apiVersion: "0.0.1",
    kind: "rekord",
    spec: {
      signature: {
        format: "x509",
        content: b64(signature),
        publicKey: { content: Buffer.from(publicKeyPem(publicKey)).toString("base64") },
      },
      data: { content: b64(statement) },
    },
  };
}

interface RawEntry {
  body: string;
  integratedTime: number;
  logID: string;
  logIndex: number;
  verification?: {
    signedEntryTimestamp?: string;
    inclusionProof?: RekorProof;
  };
}

export function parseEntry(uuid: string, raw: RawEntry): RekorEntry {
  const p = raw.verification?.inclusionProof;
  return {
    uuid,
    logIndex: raw.logIndex,
    integratedTime: raw.integratedTime,
    logId: raw.logID,
    body: raw.body,
    set: raw.verification?.signedEntryTimestamp ?? null,
    proof: p
      ? {
          logIndex: p.logIndex,
          treeSize: p.treeSize,
          rootHash: p.rootHash,
          hashes: [...p.hashes],
          checkpoint: p.checkpoint,
        }
      : null,
  };
}

const firstEntry = async (res: Response): Promise<RekorEntry> => {
  const json = (await res.json()) as Record<string, RawEntry>;
  const [uuid, raw] = Object.entries(json)[0] ?? [];
  if (!uuid || !raw) throw new Error("Rekor's answer has no entry");
  return parseEntry(uuid, raw);
};

/** Rekor v1's REST API (`/api/v1/log/entries`). */
export function rekorV1(url: string, fetcher: typeof fetch = fetch): Rekor {
  const base = url.replace(/\/+$/, "");
  const headers = { accept: "application/json", "user-agent": "triage-audit" };
  return {
    url: base,
    async record(statement, signature, publicKey) {
      const res = await fetcher(`${base}/api/v1/log/entries`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(rekordBody(statement, signature, publicKey)),
        signal: AbortSignal.timeout(20_000),
      });
      // 409: the same entry is in the log already, which answers with it.
      if (res.status !== 201 && res.status !== 409)
        throw new Error(`Rekor answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      if (res.status === 409) {
        const location = res.headers.get("location");
        const uuid = location?.split("/").pop();
        if (uuid) return this.get(uuid);
      }
      return firstEntry(res);
    },
    async get(uuid) {
      if (!/^[0-9a-f]{64,80}$/i.test(uuid)) throw new Error("not a Rekor entry UUID");
      const res = await fetcher(`${base}/api/v1/log/entries/${uuid}`, {
        headers,
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Rekor answered ${res.status} for ${uuid.slice(0, 16)}…`);
      return firstEntry(res);
    },
  };
}

/** A log key from PEM, or base64 of PEM. */
export function logKey(pemOrBase64: string): KeyObject {
  const text = pemOrBase64.includes("BEGIN") ? pemOrBase64 : Buffer.from(pemOrBase64, "base64").toString();
  return createPublicKey(text);
}

const spkiHint = (key: KeyObject) =>
  createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest()
    .subarray(0, 4);

const verifyWith = (key: KeyObject, message: Buffer, signature: Buffer): boolean => {
  try {
    // ECDSA keys sign SHA-256 digests; Ed25519 signs the message itself.
    return verify(key.asymmetricKeyType === "ed25519" ? null : "sha256", message, key, signature);
  } catch {
    return false;
  }
};

export interface Checkpoint {
  origin: string;
  size: number;
  root: string;
}

/**
 * Checks a log's checkpoint, a signed note: its text (origin, tree size, root hash in base64), a blank
 * line, then `— <name> <base64(4-byte key hint ‖ signature)>` lines. Rekor's hint is the first four
 * bytes of the SHA-256 of the key's SubjectPublicKeyInfo.
 */
export function verifyCheckpoint(
  checkpoint: string,
  key: KeyObject,
): { ok: true; checkpoint: Checkpoint } | { ok: false; reason: string } {
  const split = checkpoint.indexOf("\n\n");
  if (split < 0) return { ok: false, reason: "the checkpoint has no signature block" };
  const text = checkpoint.slice(0, split + 1);
  const [origin, size, root] = text.split("\n");
  if (!origin || !size || !root || !/^\d+$/.test(size))
    return { ok: false, reason: "the checkpoint's text isn't origin, size and root" };
  const name = origin.split(" ")[0] ?? "";
  const hint = spkiHint(key);
  const signed = checkpoint
    .slice(split + 2)
    .split("\n")
    .map((line) => /^— (\S+) (\S+)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null && m[1] === name)
    .some((m) => {
      const raw = Buffer.from(m[2] ?? "", "base64");
      return (
        raw.length > 4 &&
        raw.subarray(0, 4).equals(hint) &&
        verifyWith(key, Buffer.from(text), raw.subarray(4))
      );
    });
  if (!signed) return { ok: false, reason: `no valid signature by ${name} on the checkpoint` };
  return {
    ok: true,
    checkpoint: { origin, size: Number(size), root: Buffer.from(root, "base64").toString("hex") },
  };
}

/** Checks the signed entry timestamp: the log's signature over the entry's body, time and index. */
export function verifySet(
  entry: Pick<RekorEntry, "body" | "integratedTime" | "logId" | "logIndex" | "set">,
  key: KeyObject,
): boolean {
  if (!entry.set) return false;
  const payload = canonical({
    body: entry.body,
    integratedTime: entry.integratedTime,
    logID: entry.logId,
    logIndex: entry.logIndex,
  });
  return verifyWith(key, Buffer.from(payload), Buffer.from(entry.set, "base64"));
}

/** Whether a proof leads from an entry's leaf hash to the root the log reported for that tree. */
export function verifyInclusion(
  hash: Uint8Array,
  proof: RekorProof | null,
): { ok: true } | { ok: false; reason: string } {
  if (!proof) return { ok: false, reason: "the entry has no inclusion proof" };
  try {
    const root = rootFromLeafHash(hash, proof.logIndex, proof.treeSize, proof.hashes.map(fromHex));
    return equalBytes(root, fromHex(proof.rootHash))
      ? { ok: true }
      : { ok: false, reason: `the proof leads to ${toHex(root).slice(0, 16)}…, not the log's root` };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

export interface RekorCheck {
  uuid: string;
  logIndex: number;
  /** The entry holds this statement, signature and key. */
  matches: boolean;
  /** Its inclusion proof leads to the reported root. */
  included: boolean;
  /** The log's checkpoint for that root: verified with its key, or unchecked without one. */
  checkpoint: "verified" | "unchecked" | "failed";
  set: "verified" | "unchecked" | "failed";
  reasons: string[];
}

/** Everything an auditor would check about an anchor's Rekor entry, offline. */
export function checkRekorEntry(
  entry: RekorEntry,
  expected: { statement: string; signature: string; publicKey: Uint8Array },
  key?: KeyObject,
): RekorCheck {
  const reasons: string[] = [];
  const body = (() => {
    try {
      return JSON.parse(Buffer.from(entry.body, "base64").toString()) as {
        kind?: string;
        spec?: {
          data?: { hash?: { algorithm?: string; value?: string } };
          signature?: { content?: string; publicKey?: { content?: string } };
        };
      };
    } catch {
      return null;
    }
  })();
  const digest = createHash("sha256").update(expected.statement).digest("hex");
  const matches =
    body?.kind === "rekord" &&
    body.spec?.data?.hash?.value === digest &&
    body.spec?.signature?.content === expected.signature &&
    Buffer.from(body.spec?.signature?.publicKey?.content ?? "", "base64").toString() ===
      publicKeyPem(expected.publicKey);
  if (!matches) reasons.push("the entry doesn't hold this anchor's statement, signature and key");
  // Rekor's UUID ends with the entry's leaf hash.
  const leaf = leafHash(new Uint8Array(Buffer.from(entry.body, "base64")));
  if (!entry.uuid.toLowerCase().endsWith(toHex(leaf))) reasons.push("the UUID isn't this entry's leaf hash");
  const inclusion = verifyInclusion(leaf, entry.proof);
  if (!inclusion.ok) reasons.push(inclusion.reason);
  let checkpoint: RekorCheck["checkpoint"] = "unchecked";
  let set: RekorCheck["set"] = "unchecked";
  if (key) {
    if (entry.proof?.checkpoint) {
      const c = verifyCheckpoint(entry.proof.checkpoint, key);
      if (!c.ok) reasons.push(c.reason);
      else if (c.checkpoint.root !== entry.proof.rootHash || c.checkpoint.size !== entry.proof.treeSize)
        reasons.push("the checkpoint is for another tree head than the proof");
      checkpoint = c.ok && c.checkpoint.root === entry.proof.rootHash ? "verified" : "failed";
    } else checkpoint = "failed";
    set = verifySet(entry, key) ? "verified" : "failed";
    if (set === "failed") reasons.push("the signed entry timestamp doesn't verify");
  }
  return {
    uuid: entry.uuid,
    logIndex: entry.logIndex,
    matches,
    included: inclusion.ok,
    checkpoint,
    set,
    reasons,
  };
}
