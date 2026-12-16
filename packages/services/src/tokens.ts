/**
 * TRiage API tokens (D.9): `trg_live_<workspace>_<secret>`. The workspace part (base32 of its id) lets
 * the lookup run inside that workspace's RLS scope, so nothing has to bypass row-level security to
 * find a token; a forged workspace part just finds no matching hash. Only SHA-256 of the whole token
 * is stored. 32 random bytes of secret make guessing pointless.
 */
import { createHash, randomBytes } from "node:crypto";
import { appendAudit, type Db, schema, withWorkspace } from "@triage/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { isScope, permissionsOf, type Scope } from "./access";
import { ServiceError } from "./errors";

const PREFIX = "trg_live_";
const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const TOKEN = /^trg_live_([a-z2-7]{26})_([A-Za-z0-9_-]{43})$/;

export function base32(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function unbase32(text: string): Buffer {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of text) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error("not base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

const uuidBytes = (id: string) => Buffer.from(id.replace(/-/g, ""), "hex");
const uuidOf = (b: Buffer) => {
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

export const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

export function mintToken(workspaceId: string): { token: string; hash: string; prefix: string } {
  const ws = base32(uuidBytes(workspaceId));
  const secret = randomBytes(32).toString("base64url");
  const token = `${PREFIX}${ws}_${secret}`;
  return { token, hash: hashToken(token), prefix: `${PREFIX}…${secret.slice(-4)}` };
}

export function parseToken(token: string): { workspaceId: string } | undefined {
  const m = TOKEN.exec(token);
  if (!m) return undefined;
  const bytes = unbase32(m[1]!);
  return bytes.length === 16 ? { workspaceId: uuidOf(bytes) } : undefined;
}

export interface TokenIdentity {
  kind: "token";
  tokenId: string;
  name: string;
  workspaceId: string;
  scopes: Scope[];
  ratePerMinute: number;
  createdBy: string | null;
}

export interface TokenView {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  ratePerMinute: number;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const view = (r: typeof schema.apiTokens.$inferSelect): TokenView => ({
  id: r.id,
  name: r.name,
  prefix: r.prefix,
  scopes: r.scopes,
  ratePerMinute: r.ratePerMinute,
  createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt?.toISOString() ?? null,
  lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
  revokedAt: r.revokedAt?.toISOString() ?? null,
});

export interface CreateToken {
  workspaceId: string;
  name: string;
  scopes: string[];
  /** The user creating it, and their role: a token never carries more than its creator may do. */
  userId: string;
  role: string;
  expiresInDays?: number | null;
  ratePerMinute?: number;
  now?: Date;
}

/** Creates a token. The plain token is in the result once and is never stored. */
export async function createToken(db: Db, input: CreateToken): Promise<{ token: string; record: TokenView }> {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 80)
    throw new ServiceError(400, "a token needs a name of 1 to 80 characters");
  const scopes = [...new Set(input.scopes)];
  if (scopes.length === 0) throw new ServiceError(400, "a token needs at least one scope");
  const unknown = scopes.filter((s) => !isScope(s));
  if (unknown.length > 0) throw new ServiceError(400, `not a token scope: ${unknown.join(", ")}`);
  const allowed = permissionsOf(input.role);
  const beyond = scopes.filter((s) => !allowed.has(s as Scope));
  if (beyond.length > 0)
    throw new ServiceError(
      403,
      `your role (${input.role}) can't grant ${beyond.join(", ")}`,
      "scope_beyond_role",
    );
  const rate = input.ratePerMinute ?? 120;
  if (!Number.isInteger(rate) || rate < 1 || rate > 600)
    throw new ServiceError(400, "rate must be 1 to 600 requests a minute");
  const days = input.expiresInDays === undefined ? 90 : input.expiresInDays;
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 366))
    throw new ServiceError(400, "a token expires in 1 to 366 days, or never");
  const now = input.now ?? new Date();
  const minted = mintToken(input.workspaceId);
  const record = await withWorkspace(db, input.workspaceId, async (tx) => {
    const [row] = await tx
      .insert(schema.apiTokens)
      .values({
        workspaceId: input.workspaceId,
        name,
        prefix: minted.prefix,
        hash: minted.hash,
        scopes,
        ratePerMinute: rate,
        createdBy: input.userId,
        createdAt: now,
        expiresAt: days === null ? null : new Date(now.getTime() + days * 86_400_000),
      })
      .returning();
    await appendAudit(tx, input.workspaceId, {
      actorType: "user",
      actorId: input.userId,
      action: "token.create",
      subjectType: "token",
      subjectId: row!.id,
      data: { name, scopes, prefix: minted.prefix, expiresInDays: days },
      at: now,
    });
    return view(row!);
  });
  return { token: minted.token, record };
}

/** The workspace's tokens; `createdBy` narrows them to one person's (everyone but admins). */
export async function listTokens(db: Db, workspaceId: string, createdBy?: string): Promise<TokenView[]> {
  return withWorkspace(db, workspaceId, async (tx) =>
    (
      await tx
        .select()
        .from(schema.apiTokens)
        .where(createdBy ? eq(schema.apiTokens.createdBy, createdBy) : undefined)
        .orderBy(desc(schema.apiTokens.createdAt))
    ).map(view),
  );
}

/** Revokes a token; `onlyOwn` limits it to the user's own tokens (everyone but admins). */
export async function revokeToken(
  db: Db,
  workspaceId: string,
  id: string,
  userId: string,
  opts: { now?: Date; onlyOwn?: boolean } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  await withWorkspace(db, workspaceId, async (tx) => {
    const [row] = await tx
      .update(schema.apiTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(schema.apiTokens.id, id),
          isNull(schema.apiTokens.revokedAt),
          opts.onlyOwn ? eq(schema.apiTokens.createdBy, userId) : undefined,
        ),
      )
      .returning();
    if (!row) throw new ServiceError(404, "no such active token");
    await appendAudit(tx, workspaceId, {
      actorType: "user",
      actorId: userId,
      action: "token.revoke",
      subjectType: "token",
      subjectId: id,
      data: { name: row.name, prefix: row.prefix },
      at: now,
    });
  });
}

/** The token's principal, or undefined for a malformed, unknown, revoked or expired token. */
export async function authenticateToken(
  db: Db,
  token: string,
  now = new Date(),
): Promise<TokenIdentity | undefined> {
  const parsed = parseToken(token);
  if (!parsed) return undefined;
  return withWorkspace(db, parsed.workspaceId, async (tx) => {
    const [row] = await tx
      .select()
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.hash, hashToken(token)));
    if (!row || row.revokedAt || (row.expiresAt && row.expiresAt <= now)) return undefined;
    // last_used_at to the minute: one write a minute per token, not one per request.
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000)
      await tx.update(schema.apiTokens).set({ lastUsedAt: now }).where(eq(schema.apiTokens.id, row.id));
    return {
      kind: "token",
      tokenId: row.id,
      name: row.name,
      workspaceId: row.workspaceId,
      scopes: row.scopes.filter(isScope),
      ratePerMinute: row.ratePerMinute,
      createdBy: row.createdBy,
    };
  });
}
