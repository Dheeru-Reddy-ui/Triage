import { createHash } from "node:crypto";

/**
 * Answer cache. Keys follow plan D.6 point 8: hash(input, prompt version, model id), where the input
 * includes the change and the target-state hash, so a cached verdict is never served for a different
 * state. The in-memory cache serves one process; `ValkeyCache` (any RESP client with get/set) shares
 * answers between the API and the workers.
 */

export interface Cache {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export function cacheKey(parts: readonly string[]): string {
  const h = createHash("sha256");
  for (const p of parts) h.update(p).update("\u0000");
  return `triage:ai:${h.digest("hex")}`;
}

export class MemoryCache implements Cache {
  private readonly map = new Map<string, { value: string; expires: number }>();

  constructor(
    private readonly maxEntries = 5000,
    private readonly clock: () => number = Date.now,
  ) {}

  async get(key: string): Promise<string | undefined> {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expires <= this.clock()) {
      this.map.delete(key);
      return undefined;
    }
    // Most recently used goes last.
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.map.delete(key);
    this.map.set(key, { value, expires: this.clock() + ttlSeconds * 1000 });
    while (this.map.size > this.maxEntries) this.map.delete(this.map.keys().next().value as string);
  }
}

/** The subset of a Valkey/Redis client the cache needs (iovalkey, ioredis and node-redis fit). */
export interface RespClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
}

export class ValkeyCache implements Cache {
  constructor(private readonly client: RespClient) {}

  async get(key: string): Promise<string | undefined> {
    return (await this.client.get(key)) ?? undefined;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.client.set(key, value, "EX", ttlSeconds);
  }
}
