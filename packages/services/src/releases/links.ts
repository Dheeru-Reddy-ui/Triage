/**
 * Signed approval links (plan P8): the link a Teams card or an email carries to the approve screen.
 * It names the release, the stage and the manifest its approver will see, and expires; the HMAC
 * proves TRiage issued it. It is not a credential: approving still needs a signed-in member with the
 * stage's role.
 */
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

export interface LinkClaims {
  /** Workspace. */
  w: string;
  /** Release. */
  r: string;
  /** Stage. */
  s: string;
  /** Manifest hash. */
  h: string;
  /** Expiry, epoch seconds. */
  e: number;
}

/** The links' key, derived from AUTH_SECRET so no second secret has to be managed. */
export function linkKey(authSecret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", authSecret, "triage", "approval-links/v1", 32));
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const mac = (key: Buffer, body: string) => createHmac("sha256", key).update(`approve|${body}`).digest();

export function signLink(key: Buffer, c: LinkClaims): string {
  const body = b64(JSON.stringify(c));
  return `${body}.${b64(mac(key, body))}`;
}

export type LinkCheck =
  { ok: true; claims: LinkClaims } | { ok: false; reason: "malformed" | "forged" | "expired" };

export function readLink(key: Buffer, token: string, now: number): LinkCheck {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined || body.length > 2000) return { ok: false, reason: "malformed" };
  const want = mac(key, body);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, reason: "forged" };
  let c: LinkClaims;
  try {
    c = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LinkClaims;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (
    typeof c.e !== "number" ||
    typeof c.r !== "string" ||
    typeof c.s !== "string" ||
    typeof c.w !== "string" ||
    typeof c.h !== "string"
  )
    return { ok: false, reason: "malformed" };
  if (c.e * 1000 <= now) return { ok: false, reason: "expired" };
  return { ok: true, claims: c };
}
