/**
 * BYOK model keys (D.9) in Postgres: P3's KeyVault (validation with a 1-token call, AES-256-GCM under a
 * per-workspace data key wrapped by TRIAGE_MASTER_KEY) over a KeyStore that keeps every row inside its
 * workspace's RLS scope.
 */
import type { KeyResolver, KeyStore, KeyVault, RoleRegistry, Sealed, StoredKey } from "@triage/ai";
import { appendAudit, type Db, schema, withWorkspace } from "@triage/db";
import { and, eq } from "drizzle-orm";
import { ServiceError } from "./errors";

/**
 * Hosted providers with a key. No per-workspace endpoint: on a hosted server a workspace-supplied URL
 * would let anyone make the server call any address (SSRF). Self-hosted deployments point OLLAMA_BASE
 * at their own Ollama for local-only mode.
 */
export const BYOK_PROVIDERS = ["nvidia", "groq", "openrouter", "zai"] as const;

const pack = (s: Sealed) =>
  Buffer.concat([Buffer.from(s.iv, "base64"), Buffer.from(s.tag, "base64"), Buffer.from(s.data, "base64")]);
const unpack = (b: Buffer): Sealed => ({
  iv: b.subarray(0, 12).toString("base64"),
  tag: b.subarray(12, 28).toString("base64"),
  data: b.subarray(28).toString("base64"),
});

export class PgKeyStore implements KeyStore {
  constructor(private readonly db: Db) {}

  async getDataKey(workspace: string) {
    return withWorkspace(this.db, workspace, async (tx) => {
      const [r] = await tx
        .select()
        .from(schema.workspaceKeys)
        .where(eq(schema.workspaceKeys.workspaceId, workspace));
      return r ? { workspace, kekId: r.kekId, sealed: unpack(r.wrapped) } : undefined;
    });
  }

  async putDataKey(k: { workspace: string; kekId: string; sealed: Sealed }) {
    await withWorkspace(this.db, k.workspace, (tx) =>
      tx
        .insert(schema.workspaceKeys)
        .values({ workspaceId: k.workspace, kekId: k.kekId, wrapped: pack(k.sealed) })
        .onConflictDoUpdate({
          target: schema.workspaceKeys.workspaceId,
          set: { kekId: k.kekId, wrapped: pack(k.sealed) },
        }),
    );
  }

  async getKey(workspace: string, provider: string) {
    return withWorkspace(this.db, workspace, async (tx) => {
      const [r] = await tx
        .select()
        .from(schema.providerKeys)
        .where(
          and(eq(schema.providerKeys.workspaceId, workspace), eq(schema.providerKeys.provider, provider)),
        );
      return r ? stored(r) : undefined;
    });
  }

  async putKey(k: StoredKey) {
    await withWorkspace(this.db, k.workspace, async (tx) => {
      await tx
        .delete(schema.providerKeys)
        .where(
          and(eq(schema.providerKeys.workspaceId, k.workspace), eq(schema.providerKeys.provider, k.provider)),
        );
      await tx.insert(schema.providerKeys).values({
        workspaceId: k.workspace,
        provider: k.provider,
        sealed: pack(k.sealed),
        last4: k.last4,
        validatedModel: k.validatedModel,
        createdAt: new Date(k.addedAt),
      });
    });
  }

  async deleteKey(workspace: string, provider: string) {
    await withWorkspace(this.db, workspace, (tx) =>
      tx
        .delete(schema.providerKeys)
        .where(
          and(eq(schema.providerKeys.workspaceId, workspace), eq(schema.providerKeys.provider, provider)),
        ),
    );
  }

  async listKeys(workspace: string) {
    return withWorkspace(this.db, workspace, async (tx) =>
      (await tx.select().from(schema.providerKeys).where(eq(schema.providerKeys.workspaceId, workspace))).map(
        stored,
      ),
    );
  }
}

const stored = (r: typeof schema.providerKeys.$inferSelect): StoredKey => ({
  workspace: r.workspaceId,
  provider: r.provider,
  sealed: unpack(r.sealed),
  last4: r.last4,
  addedAt: r.createdAt.toISOString(),
  validatedModel: r.validatedModel ?? "",
});

export interface KeyDeps {
  db: Db;
  vault: KeyVault;
  registry: RoleRegistry;
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
}

export async function addProviderKey(
  d: KeyDeps,
  input: { workspaceId: string; provider: string; apiKey: string; userId: string },
): Promise<{ provider: string; last4: string }> {
  if (!(BYOK_PROVIDERS as readonly string[]).includes(input.provider))
    throw new ServiceError(400, `bring-your-own keys work for ${BYOK_PROVIDERS.join(", ")}`);
  const r = await d.vault.add(d.registry, input.workspaceId, input.provider, input.apiKey, {
    fetch: d.fetch,
    env: d.env,
  });
  if (!r.ok) throw new ServiceError(400, r.reason, "key_rejected");
  await withWorkspace(d.db, input.workspaceId, (tx) =>
    appendAudit(tx, input.workspaceId, {
      actorType: "user",
      actorId: input.userId,
      action: "provider_key.add",
      subjectType: "provider_key",
      subjectId: input.provider,
      data: { provider: input.provider, last4: r.last4 },
    }),
  );
  return { provider: input.provider, last4: r.last4 };
}

export async function removeProviderKey(
  d: KeyDeps,
  input: { workspaceId: string; provider: string; userId: string },
) {
  const existing = await d.vault.list(input.workspaceId);
  if (!existing.some((k) => k.provider === input.provider))
    throw new ServiceError(404, `no ${input.provider} key`);
  await d.vault.remove(input.workspaceId, input.provider);
  await withWorkspace(d.db, input.workspaceId, (tx) =>
    appendAudit(tx, input.workspaceId, {
      actorType: "user",
      actorId: input.userId,
      action: "provider_key.remove",
      subjectType: "provider_key",
      subjectId: input.provider,
    }),
  );
}

/**
 * The workspace's own keys as a router key resolver, with no fallback to the shared keys: a workspace
 * that brought keys runs on them alone, so its AI reviews don't count against TRiage's quota.
 */
export async function ownKeys(
  vault: KeyVault,
  workspaceId: string,
): Promise<{ providers: string[]; keys: KeyResolver }> {
  const resolver = await vault.resolverFor(workspaceId, () => undefined);
  const providers = (await vault.list(workspaceId)).map((k) => k.provider);
  return { providers, keys: (p) => resolver(p, workspaceId) };
}
