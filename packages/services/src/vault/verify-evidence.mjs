#!/usr/bin/env node
// Checks a TRiage evidence pack without TRiage: Node 18 or later and nothing else.
// Unzip the bundle, then in its folder run:  node verify.mjs
// It checks TRiage's Ed25519 signature over manifest.json, every file's SHA-256, the release
// manifest's hash, each passkey approval's WebAuthn signature over that hash, each policy decision's
// input hash, and each audit event's hash and its Merkle proof to a signed daily anchor.
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? ".";
const read = (name) => readFileSync(join(dir, name));
const sha256 = (...parts) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
};
const hex = (b) => Buffer.from(b).toString("hex");
const b64u = (s) => Buffer.from(s, "base64url");

let passed = 0;
let failed = 0;
function check(ok, what) {
  console.log(`${ok ? "ok  " : "FAIL"}  ${what}`);
  if (ok) passed++;
  else failed++;
  return ok;
}
function attempt(what, fn) {
  try {
    return check(Boolean(fn()), what);
  } catch (e) {
    return check(false, `${what} (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** JSON with sorted keys at every level, as TRiage hashes it. */
function canonical(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  return `{${Object.keys(v)
    .filter((k) => v[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
    .join(",")}}`;
}

/** Enough CBOR for a COSE public key: integers, byte and text strings, arrays and maps. */
function cbor(buf) {
  let i = 0;
  const item = () => {
    const b = buf[i++];
    const major = b >> 5;
    let n = b & 31;
    if (n === 24) n = buf[i++];
    else if (n === 25) {
      n = buf.readUInt16BE(i);
      i += 2;
    } else if (n === 26) {
      n = buf.readUInt32BE(i);
      i += 4;
    } else if (n > 26) throw new Error("unsupported CBOR length");
    if (major === 0) return n;
    if (major === 1) return -1 - n;
    if (major === 2 || major === 3) {
      const v = buf.subarray(i, i + n);
      i += n;
      return major === 2 ? v : v.toString("utf8");
    }
    if (major === 4) return Array.from({ length: n }, () => item());
    if (major === 5) {
      const m = new Map();
      for (let k = 0; k < n; k++) {
        const key = item();
        m.set(key, item());
      }
      return m;
    }
    throw new Error(`unsupported CBOR major type ${major}`);
  };
  return item();
}

/** A COSE key (ES256, RS256 or EdDSA) as a Node public key, and how to verify with it. */
function coseKey(bytes) {
  const m = cbor(bytes);
  const kty = m.get(1);
  const enc = (b) => Buffer.from(b).toString("base64url");
  if (kty === 2 && m.get(-1) === 1)
    return {
      hash: "sha256",
      key: createPublicKey({
        key: { kty: "EC", crv: "P-256", x: enc(m.get(-2)), y: enc(m.get(-3)) },
        format: "jwk",
      }),
    };
  if (kty === 3)
    return {
      hash: "sha256",
      key: createPublicKey({ key: { kty: "RSA", n: enc(m.get(-1)), e: enc(m.get(-2)) }, format: "jwk" }),
    };
  if (kty === 1 && m.get(-1) === 6)
    return {
      hash: null,
      key: createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: enc(m.get(-2)) }, format: "jwk" }),
    };
  throw new Error(`a COSE key of type ${kty} isn't supported here`);
}

/** RFC 9162 §2.1.3.2: the root an audit path leads to from a leaf hash. */
function rootFromLeafHash(hash, index, size, proof) {
  if (index < 0 || index >= size) throw new Error(`leaf ${index} is not in a tree of ${size}`);
  let fn = index;
  let sn = size - 1;
  let r = hash;
  for (const p of proof) {
    if (sn === 0) throw new Error("the proof is longer than the tree is deep");
    if (fn % 2 === 1 || fn === sn) {
      r = sha256(Buffer.from([1]), p, r);
      if (fn % 2 === 0)
        while (fn % 2 === 0 && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
    } else r = sha256(Buffer.from([1]), r, p);
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  if (sn !== 0) throw new Error("the proof is shorter than the tree is deep");
  return r;
}

/** An Ed25519 public key's id: the first 16 hex characters of its SHA-256. */
const keyIdOf = (pem) => hex(sha256(b64u(createPublicKey(pem).export({ format: "jwk" }).x))).slice(0, 16);

// 1. TRiage's signature over the pack's manifest, and every file's hash.
const manifestBytes = read("manifest.json");
const pack = JSON.parse(manifestBytes.toString("utf8"));
const pem = read("public-key.pem").toString("utf8");
check(keyIdOf(pem) === pack.key.id, `public-key.pem is TRiage key ${pack.key.id}`);
attempt("TRiage's Ed25519 signature over manifest.json verifies", () =>
  verify(
    null,
    manifestBytes,
    createPublicKey(pem),
    Buffer.from(read("manifest.sig").toString("utf8").trim(), "base64"),
  ),
);
for (const f of pack.files) {
  attempt(`${f.path} matches its SHA-256 in manifest.json`, () => {
    const data = read(f.path);
    return data.length === f.bytes && hex(sha256(data)) === f.sha256;
  });
}

// 2. The release's manifest: what was approved and deployed.
const ev = JSON.parse(read("evidence.json").toString("utf8"));
check(
  hex(sha256(canonical(ev.manifest))) === ev.manifestHash,
  `the release manifest hashes to ${ev.manifestHash}`,
);
check(ev.manifestHash === pack.manifestHash, "manifest.json names the same release manifest");

// 3. Passkey approvals: a WebAuthn assertion whose challenge is the manifest's SHA-256.
for (const a of ev.approvals) {
  const who = `${a.actor ?? "someone"}'s ${a.decision} of ${a.stageId}`;
  if (!a.passkey) {
    console.log(`      ${who} isn't signed with a passkey`);
    continue;
  }
  const p = a.passkey;
  attempt(`${who}: the passkey signed manifest ${a.manifestHash.slice(0, 16)}… from ${p.origin}`, () => {
    const client = JSON.parse(b64u(p.response.clientDataJSON).toString("utf8"));
    return (
      client.type === "webauthn.get" &&
      client.challenge === Buffer.from(a.manifestHash, "hex").toString("base64url") &&
      client.origin === p.origin
    );
  });
  attempt(`${who}: for ${p.rpID}, with the person present and verified`, () => {
    const auth = b64u(p.response.authenticatorData);
    return auth.subarray(0, 32).equals(sha256(p.rpID)) && (auth[32] & 0x05) === 0x05;
  });
  attempt(`${who}: the signature verifies with passkey ${p.credential.slice(0, 12)}…'s public key`, () => {
    const { hash, key } = coseKey(Buffer.from(p.publicKey, "base64"));
    const signed = Buffer.concat([
      b64u(p.response.authenticatorData),
      sha256(b64u(p.response.clientDataJSON)),
    ]);
    return verify(hash, signed, key, b64u(p.response.signature));
  });
}

// 4. The release policy's decisions: each input hashes as recorded.
for (const d of ev.policy?.decisions ?? [])
  check(
    hex(sha256(canonical(d.input))) === d.inputHash,
    `policy decision at ${d.point}${d.stageId ? ` (${d.stageId})` : ""}: ${d.allow ? "allowed" : "denied"}, input as recorded`,
  );

// 5. The release's audit events: each hash, and its proof to a signed daily anchor.
const keys = new Map(Object.entries(ev.audit?.keys ?? {}));
for (const e of ev.audit?.events ?? []) {
  const body = canonical({
    workspaceId: e.workspaceId,
    seq: e.seq,
    createdAt: e.createdAt,
    actorType: e.actorType,
    actorId: e.actorId,
    actorName: e.actorName,
    action: e.action,
    subjectType: e.subjectType,
    subjectId: e.subjectId,
    data: e.data,
  });
  check(
    hex(sha256(`${e.prevHash}\n${body}`)) === e.hash,
    `audit event ${e.seq} (${e.action}) hashes as recorded`,
  );
  if (!e.proof) {
    console.log(`      audit event ${e.seq} isn't anchored yet: the next daily anchor covers it`);
    continue;
  }
  attempt(`audit event ${e.seq} (${e.action}) is in the anchor of ${e.proof.day}, signed by TRiage`, () => {
    const statement = JSON.parse(e.proof.statement);
    const key = keys.get(statement.key);
    if (!key || keyIdOf(key) !== statement.key) throw new Error(`no trusted key ${statement.key}`);
    const root = rootFromLeafHash(
      sha256(Buffer.from([0]), Buffer.from(e.hash, "hex")),
      e.proof.index,
      e.proof.size,
      e.proof.path.map((h) => Buffer.from(h, "hex")),
    );
    return (
      hex(root) === statement.root &&
      verify(
        null,
        Buffer.from(e.proof.statement, "utf8"),
        createPublicKey(key),
        Buffer.from(e.proof.signature, "base64"),
      )
    );
  });
  if (e.proof.rekorUuid) console.log(`      in Rekor too: rekor-cli get --uuid ${e.proof.rekorUuid}`);
}

console.log(failed ? `\n${failed} of ${passed + failed} checks FAIL` : `\nAll ${passed} checks pass.`);
process.exit(failed ? 1 : 0);
