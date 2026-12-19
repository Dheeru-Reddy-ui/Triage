/**
 * A software passkey for tests: a P-256 key that answers WebAuthn assertion requests the way an
 * authenticator does (authenticator data, client data, an ES256 signature over both), with its COSE
 * public key as Better Auth stores it. Tests only: real approvals come from people's devices.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import type { Db } from "@triage/db";
import { schema } from "@triage/db";

export interface FakePasskey {
  credentialID: string;
  publicKey: string;
  /** Signs a challenge (base64url); the options change what a real authenticator couldn't. */
  sign(
    challenge: string,
    opts?: { origin?: string | undefined; rpID?: string | undefined; verified?: boolean | undefined },
  ): AuthenticationResponseJSON;
}

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");

export function fakePasskey(rpID = "localhost", origin = "http://localhost:3040"): FakePasskey {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const cose = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, new Uint8Array(Buffer.from(jwk.x ?? "", "base64url"))],
      [-3, new Uint8Array(Buffer.from(jwk.y ?? "", "base64url"))],
    ]),
  );
  const credentialID = randomBytes(16).toString("base64url");
  let counter = 0;
  return {
    credentialID,
    publicKey: Buffer.from(cose).toString("base64"),
    sign(challenge, opts = {}) {
      const clientData = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge,
          origin: opts.origin ?? origin,
          crossOrigin: false,
        }),
      );
      counter++;
      const count = Buffer.alloc(4);
      count.writeUInt32BE(counter);
      // User present, and verified unless told otherwise.
      const flags = Buffer.from([0x01 | (opts.verified === false ? 0 : 0x04)]);
      const authData = Buffer.concat([
        createHash("sha256")
          .update(opts.rpID ?? rpID)
          .digest(),
        flags,
        count,
      ]);
      const signed = Buffer.concat([authData, createHash("sha256").update(clientData).digest()]);
      return {
        id: credentialID,
        rawId: credentialID,
        type: "public-key",
        response: {
          clientDataJSON: b64u(clientData),
          authenticatorData: b64u(authData),
          signature: b64u(sign("sha256", signed, privateKey)),
        },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
  };
}

/** Registers the passkey for a user, as Better Auth would after a registration ceremony. */
export async function registerPasskey(db: Db, userId: string, key: FakePasskey, name = "Test key") {
  await db.insert(schema.passkeys).values({
    name,
    publicKey: key.publicKey,
    userId,
    credentialID: key.credentialID,
    counter: 0,
    deviceType: "singleDevice",
    backedUp: false,
    transports: "internal",
  });
}
