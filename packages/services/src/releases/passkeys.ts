/**
 * Passkey-signed approvals (plan P9): the approver's passkey signs the release's manifest. The
 * WebAuthn challenge is the manifest's SHA-256 itself, so the signature binds the approval to exactly
 * what the approver saw, and anyone with the credential's public key can check it later: the
 * approval keeps the assertion and the key, and the evidence pack carries both. The passkey is one
 * the approver registered for signing in (Better Auth's passkeys); each signature counts once.
 */
import { createHash } from "node:crypto";
import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  type PublicKeyCredentialRequestOptionsJSON,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { schema, type Tx } from "@triage/db";
import { and, eq, sql } from "drizzle-orm";
import { ServiceError } from "../errors";

const { passkeys, approvals } = schema;

/** Where passkeys are used: the web app's host (the relying party) and its origins. */
export interface WebAuthnSettings {
  rpID: string;
  origins: string[];
}

export function webAuthnFor(publicUrl: string): WebAuthnSettings {
  const u = new URL(publicUrl);
  return { rpID: u.hostname, origins: [u.origin] };
}

/** The challenge an approval signs: the manifest hash's 32 bytes. */
export function approvalChallenge(manifestHash: string): Uint8Array<ArrayBuffer> {
  if (!/^[0-9a-f]{64}$/.test(manifestHash))
    throw new ServiceError(409, "the release has no manifest yet", "conflict");
  return new Uint8Array(Buffer.from(manifestHash, "hex"));
}

/** What an approval keeps of its signature: enough to verify it again without TRiage. */
export interface StoredSignature {
  verified: true;
  manifestHash: string;
  /** The passkey's credential id (base64url). */
  credential: string;
  /** Its COSE public key (base64), as registered. */
  publicKey: string;
  counter: number;
  userVerified: boolean;
  rpID: string;
  origin: string;
  response: AuthenticationResponseJSON;
}

/** Options for the browser's ceremony: the approver's passkeys, the manifest as the challenge. */
export async function signingOptions(
  tx: Tx,
  settings: WebAuthnSettings,
  userId: string,
  manifestHash: string,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const keys = await tx
    .select({ credentialID: passkeys.credentialID, transports: passkeys.transports })
    .from(passkeys)
    .where(eq(passkeys.userId, userId));
  if (keys.length === 0)
    throw new ServiceError(
      409,
      "add a passkey to your account first: approvals for this stage are signed with one",
      "no_passkey",
    );
  return generateAuthenticationOptions({
    rpID: settings.rpID,
    challenge: approvalChallenge(manifestHash),
    allowCredentials: keys.map((k) => ({
      id: k.credentialID,
      ...(k.transports ? { transports: k.transports.split(",") } : {}),
    })),
    userVerification: "required",
    timeout: 120_000,
  });
}

const signatureOf = (r: AuthenticationResponseJSON) =>
  createHash("sha256").update(r.response.signature).digest("hex");

/**
 * Checks an assertion: one of the approver's own passkeys, over this manifest, from TRiage's origin,
 * with the person verified (PIN or biometrics), and not used for an approval before.
 */
export async function verifySigned(
  tx: Tx,
  settings: WebAuthnSettings,
  o: { userId: string; releaseId: string; manifestHash: string; response: AuthenticationResponseJSON },
): Promise<StoredSignature> {
  const [key] = await tx
    .select()
    .from(passkeys)
    .where(and(eq(passkeys.credentialID, o.response.id), eq(passkeys.userId, o.userId)))
    .limit(1);
  if (!key) throw new ServiceError(403, "that passkey isn't one of yours", "bad_signature");
  const [used] = await tx
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.releaseId, o.releaseId),
        sql`${approvals.assertion}->>'signatureHash' = ${signatureOf(o.response)}`,
      ),
    )
    .limit(1);
  if (used) throw new ServiceError(409, "this signature was used for an approval already", "bad_signature");
  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response: o.response,
      expectedChallenge: Buffer.from(approvalChallenge(o.manifestHash)).toString("base64url"),
      expectedOrigin: settings.origins,
      expectedRPID: settings.rpID,
      credential: {
        id: key.credentialID,
        publicKey: new Uint8Array(Buffer.from(key.publicKey, "base64")),
        counter: key.counter,
        ...(key.transports ? { transports: key.transports.split(",") as AuthenticatorTransport[] } : {}),
      },
      requireUserVerification: true,
    });
  } catch (e) {
    throw new ServiceError(
      403,
      `the passkey signature doesn't verify: ${e instanceof Error ? e.message : String(e)}`,
      "bad_signature",
    );
  }
  if (!verification.verified)
    throw new ServiceError(403, "the passkey signature doesn't verify", "bad_signature");
  const info = verification.authenticationInfo;
  await tx.update(passkeys).set({ counter: info.newCounter }).where(eq(passkeys.id, key.id));
  return {
    verified: true,
    manifestHash: o.manifestHash,
    credential: key.credentialID,
    publicKey: key.publicKey,
    counter: info.newCounter,
    userVerified: info.userVerified,
    rpID: info.rpID,
    origin: info.origin,
    response: o.response,
  };
}

/** The stored form, with the signature's hash for the replay check. */
export const storedSignature = (s: StoredSignature) => ({ ...s, signatureHash: signatureOf(s.response) });
