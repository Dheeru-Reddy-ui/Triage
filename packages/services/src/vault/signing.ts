/**
 * TRiage's signing key (plan P9, ADR-024): Ed25519 through @noble/ed25519, from TRIAGE_SIGNING_SEED
 * (32 bytes, base64). It signs the audit log's daily anchors and the evidence packs. Auditors check
 * them with its public key, which `/v1/audit/keys` serves and every evidence pack carries; earlier
 * keys stay trusted through TRIAGE_TRUSTED_KEYS after a rotation.
 */
import { createHash } from "node:crypto";
import * as ed from "@noble/ed25519";

export interface SigningKey {
  /** The first 16 hex characters of the public key's SHA-256. */
  id: string;
  publicKey: Uint8Array;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

export const keyId = (publicKey: Uint8Array): string =>
  createHash("sha256").update(publicKey).digest("hex").slice(0, 16);

export async function signingKeyFromSeed(seed: Uint8Array): Promise<SigningKey> {
  if (seed.length !== 32) throw new Error("an Ed25519 seed is 32 bytes");
  const secret = Uint8Array.from(seed);
  const publicKey = await ed.getPublicKeyAsync(secret);
  return { id: keyId(publicKey), publicKey, sign: (message) => ed.signAsync(message, secret) };
}

/** The key from a base64 seed, as TRIAGE_SIGNING_SEED holds it. */
export const signingKeyFromBase64 = (seed: string): Promise<SigningKey> =>
  signingKeyFromSeed(new Uint8Array(Buffer.from(seed.trim(), "base64")));

export function verifySignature(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): Promise<boolean> {
  return ed.verifyAsync(signature, message, publicKey).catch(() => false);
}

/** The public keys anchors and packs may be signed with, by key id. */
export function trustedKeys(current: SigningKey, earlier?: string): Map<string, Uint8Array> {
  const keys = new Map<string, Uint8Array>([[current.id, current.publicKey]]);
  for (const part of (earlier ?? "").split(",")) {
    const raw = part.trim();
    if (!raw) continue;
    const key = new Uint8Array(Buffer.from(raw, "base64"));
    if (key.length !== 32)
      throw new Error("each of TRIAGE_TRUSTED_KEYS is a 32-byte Ed25519 public key, base64");
    keys.set(keyId(key), key);
  }
  return keys;
}

const SPKI_ED25519 = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

/** The public key as PEM (SubjectPublicKeyInfo), the form Rekor, openssl and rekor-cli take. */
export function publicKeyPem(publicKey: Uint8Array): string {
  const der = Buffer.concat([SPKI_ED25519, publicKey]);
  const lines = der.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----\n`;
}

export const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
export const fromB64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"));
