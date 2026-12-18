import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chat, ProviderError } from "./providers";
import { baseUrlOf, type ProviderDef, type RoleRegistry } from "./roles";
import type { KeyResolver } from "./router";

/**
 * Bring your own key (plan D.9). A workspace pastes a free provider key; it is checked with a
 * 1-token call, then stored with envelope encryption: the key is sealed with AES-256-GCM under a
 * data key of the workspace's own, and that data key is sealed under the master key (TRIAGE_MASTER_KEY,
 * 32 bytes base64, kept in k8s secrets). The workspace and provider are bound in as associated
 * data, so a sealed key copied to another workspace or provider won't open. Keys are never logged:
 * the record keeps only the last four characters for display.
 */

const ALG = "aes-256-gcm";

export interface Sealed {
  iv: string;
  tag: string;
  data: string;
}

export interface WorkspaceDataKey {
  workspace: string;
  kekId: string;
  sealed: Sealed;
}

export interface StoredKey {
  workspace: string;
  provider: string;
  sealed: Sealed;
  last4: string;
  addedAt: string;
  validatedModel: string;
}

function seal(key: Buffer, plain: Buffer, aad: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv(ALG, key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([c.update(plain), c.final()]);
  return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
}

function open(key: Buffer, s: Sealed, aad: string): Buffer {
  const d = createDecipheriv(ALG, key, Buffer.from(s.iv, "base64"));
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(Buffer.from(s.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(s.data, "base64")), d.final()]);
}

export function parseKek(text: string | undefined): Buffer {
  if (!text) throw new Error("TRIAGE_MASTER_KEY is not set (32 random bytes, base64)");
  const key = Buffer.from(text, "base64");
  if (key.length !== 32) throw new Error("TRIAGE_MASTER_KEY must decode to exactly 32 bytes");
  return key;
}

/** Storage for sealed keys: Postgres in the API, a Map in tests. */
export interface KeyStore {
  getDataKey(workspace: string): Promise<WorkspaceDataKey | undefined>;
  putDataKey(k: WorkspaceDataKey): Promise<void>;
  getKey(workspace: string, provider: string): Promise<StoredKey | undefined>;
  putKey(k: StoredKey): Promise<void>;
  deleteKey(workspace: string, provider: string): Promise<void>;
  listKeys(workspace: string): Promise<StoredKey[]>;
}

export class MemoryKeyStore implements KeyStore {
  private readonly dataKeys = new Map<string, WorkspaceDataKey>();
  private readonly keys = new Map<string, StoredKey>();

  async getDataKey(workspace: string) {
    return this.dataKeys.get(workspace);
  }
  async putDataKey(k: WorkspaceDataKey) {
    this.dataKeys.set(k.workspace, k);
  }
  async getKey(workspace: string, provider: string) {
    return this.keys.get(`${workspace}|${provider}`);
  }
  async putKey(k: StoredKey) {
    this.keys.set(`${k.workspace}|${k.provider}`, k);
  }
  async deleteKey(workspace: string, provider: string) {
    this.keys.delete(`${workspace}|${provider}`);
  }
  async listKeys(workspace: string) {
    return [...this.keys.values()].filter((k) => k.workspace === workspace);
  }
}

export type ValidationResult = { ok: true; model: string } | { ok: false; reason: string };

/** One request with max_tokens 1 to the provider's first model in the registry. */
export async function validateKey(
  registry: RoleRegistry,
  provider: string,
  apiKey: string,
  opts: { fetch?: typeof fetch; env?: Record<string, string | undefined>; timeoutMs?: number } = {},
): Promise<ValidationResult> {
  const p = registry.providers[provider];
  if (!p) return { ok: false, reason: `unknown provider ${provider}` };
  const model = Object.values(registry.roles)
    .flat()
    .find((c) => c.provider === provider)?.model;
  if (!model) return { ok: false, reason: `no role uses ${provider}` };
  try {
    await chat(
      { baseUrl: baseUrlOf(p, opts.env), apiKey },
      { model, messages: [{ role: "user", content: "Reply with OK." }], maxTokens: 1 },
      { fetch: opts.fetch, timeoutMs: opts.timeoutMs ?? 20_000 },
    );
    return { ok: true, model };
  } catch (e) {
    if (e instanceof ProviderError) {
      if (e.kind === "auth") return { ok: false, reason: `${provider} rejected the key` };
      // A rate-limited or busy provider still recognized the key.
      if (e.kind === "rate_limit") return { ok: true, model };
      return { ok: false, reason: `${provider} could not be reached to check the key (${e.kind})` };
    }
    throw e;
  }
}

export class KeyVault {
  constructor(
    private readonly kek: Buffer,
    private readonly store: KeyStore,
    private readonly kekId = "kek-1",
  ) {}

  private async dataKey(workspace: string): Promise<Buffer> {
    const existing = await this.store.getDataKey(workspace);
    if (existing) return open(this.kek, existing.sealed, `dek|${workspace}|${existing.kekId}`);
    const dek = randomBytes(32);
    await this.store.putDataKey({
      workspace,
      kekId: this.kekId,
      sealed: seal(this.kek, dek, `dek|${workspace}|${this.kekId}`),
    });
    return dek;
  }

  /** Validates and stores a key. The plain key is never returned or logged. */
  async add(
    registry: RoleRegistry,
    workspace: string,
    provider: string,
    apiKey: string,
    opts: { fetch?: typeof fetch; env?: Record<string, string | undefined>; now?: Date } = {},
  ): Promise<{ ok: true; last4: string } | { ok: false; reason: string }> {
    const trimmed = apiKey.trim();
    if (trimmed.length < 8) return { ok: false, reason: "that doesn't look like an API key" };
    const check = await validateKey(registry, provider, trimmed, opts);
    if (!check.ok) return check;
    const dek = await this.dataKey(workspace);
    const last4 = trimmed.slice(-4);
    await this.store.putKey({
      workspace,
      provider,
      sealed: seal(dek, Buffer.from(trimmed, "utf8"), `key|${workspace}|${provider}`),
      last4,
      addedAt: (opts.now ?? new Date()).toISOString(),
      validatedModel: check.model,
    });
    return { ok: true, last4 };
  }

  async reveal(workspace: string, provider: string): Promise<string | undefined> {
    const k = await this.store.getKey(workspace, provider);
    if (!k) return undefined;
    const dek = await this.dataKey(workspace);
    return open(dek, k.sealed, `key|${workspace}|${provider}`).toString("utf8");
  }

  async remove(workspace: string, provider: string): Promise<void> {
    await this.store.deleteKey(workspace, provider);
  }

  /**
   * Seals another of the workspace's secrets (a Teams webhook URL) under its data key; `label` binds
   * the ciphertext to its use, so it can't be opened as something else.
   */
  async sealFor(workspace: string, label: string, plain: string): Promise<Buffer> {
    const sealed = seal(
      await this.dataKey(workspace),
      Buffer.from(plain, "utf8"),
      `secret|${workspace}|${label}`,
    );
    return Buffer.from(JSON.stringify(sealed), "utf8");
  }

  async openFor(workspace: string, label: string, sealed: Buffer): Promise<string> {
    const s = JSON.parse(Buffer.from(sealed).toString("utf8")) as Sealed;
    return open(await this.dataKey(workspace), s, `secret|${workspace}|${label}`).toString("utf8");
  }

  /** Display rows: provider, last four characters, when added. */
  async list(workspace: string): Promise<Array<{ provider: string; last4: string; addedAt: string }>> {
    return (await this.store.listKeys(workspace)).map((k) => ({
      provider: k.provider,
      last4: k.last4,
      addedAt: k.addedAt,
    }));
  }

  /**
   * A key resolver for the router: the workspace's own keys first, then the shared ones. Decrypted
   * keys are cached in memory for the life of the resolver only.
   */
  async resolverFor(workspace: string, shared: KeyResolver): Promise<KeyResolver> {
    const own = new Map<string, string>();
    for (const k of await this.store.listKeys(workspace)) {
      const plain = await this.reveal(workspace, k.provider);
      if (plain) own.set(k.provider, plain);
    }
    return (p: ProviderDef, ws?: string) => (ws === workspace ? own.get(p.name) : undefined) ?? shared(p, ws);
  }
}
