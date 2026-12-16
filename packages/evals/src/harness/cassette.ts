import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Record/replay cassettes for provider calls (plan P5, E.5). A cassette wraps fetch. Recording keeps
 * each chat completion's response under a key derived from the request; replay serves it back with
 * no network call, so CI scores the AI metrics from a recorded live run and a pull request spends
 * no hosted quota. A replay that misses (a prompt, the evidence or the code changed) fails loudly
 * instead of calling out: the cassette is re-recorded on the next live run.
 *
 * Kept: the request's host, path and model, a hash of its body, and the response. Never kept:
 * request headers (keys travel there), the query string, or the request text itself.
 */

export type CassetteMode = "record" | "replay";

export interface CassetteEntry {
  /** Hash of host, path and canonical body, then `#n` for the n-th identical request of the run. */
  key: string;
  url: string;
  model: string;
  status: number;
  contentType: string;
  body: string;
  ms: number;
}

export class CassetteMiss extends Error {
  override name = "CassetteMiss";
}

/** JSON with sorted keys, so the same request always hashes the same. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  return value;
}

/** Host and path; a loopback host loses its port, which a local mock picks at random each run. */
function bareUrl(url: string): string {
  const u = new URL(url);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  return `${loopback ? "localhost" : u.host}${u.pathname}`;
}

export class Cassette {
  private readonly entries = new Map<string, CassetteEntry>();
  private readonly seen = new Map<string, number>();
  readonly stats = { hits: 0, misses: 0, recorded: 0 };

  constructor(
    readonly path: string,
    readonly mode: CassetteMode,
    private readonly inner: typeof fetch = fetch,
  ) {
    // Recording starts empty, so a re-recorded cassette holds no stale answers.
    if (mode === "replay" && existsSync(path)) {
      for (const line of readFileSync(path, "utf8").split("\n"))
        if (line.trim()) {
          const e = JSON.parse(line) as CassetteEntry;
          this.entries.set(e.key, e);
        }
    } else if (mode === "replay") throw new Error(`no cassette at ${path}: record one with a live run`);
  }

  get size(): number {
    return this.entries.size;
  }

  static keyOf(url: string, body: string): string {
    let parsed: unknown = body;
    try {
      parsed = JSON.parse(body);
    } catch {}
    return createHash("sha256")
      .update(`${bareUrl(url)}\n${JSON.stringify(canonical(parsed))}`)
      .digest("hex")
      .slice(0, 32);
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === "string" ? init.body : "";
    const base = Cassette.keyOf(url, body);
    const n = this.seen.get(base) ?? 0;
    this.seen.set(base, n + 1);
    const key = `${base}#${n}`;
    let model = "";
    try {
      model = String((JSON.parse(body) as { model?: unknown }).model ?? "");
    } catch {}
    if (this.mode === "replay") {
      const e = this.entries.get(key);
      if (!e) {
        this.stats.misses++;
        throw new CassetteMiss(`cassette miss for ${model || "a request"} at ${bareUrl(url)} (${key})`);
      }
      this.stats.hits++;
      return new Response(e.body, { status: e.status, headers: { "content-type": e.contentType } });
    }
    const t0 = Date.now();
    const res = await this.inner(input, init);
    const text = await res.text();
    this.entries.set(key, {
      key,
      url: bareUrl(url),
      model,
      status: res.status,
      contentType: res.headers.get("content-type") ?? "application/json",
      body: text,
      ms: Date.now() - t0,
    });
    this.stats.recorded++;
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
  };

  /** Writes the cassette, sorted by key so re-recordings diff cleanly. Replay never writes. */
  save(): void {
    if (this.mode !== "record") return;
    mkdirSync(dirname(this.path), { recursive: true });
    const lines = [...this.entries.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((e) => JSON.stringify(e));
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, `${lines.join("\n")}\n`);
    renameSync(tmp, this.path);
  }
}
