import type { CandidateDef, RoleRegistry } from "./roles";

/**
 * Free-tier budgets, checked before every call so a storm of 429s can't happen (plan P3). Two layers:
 *
 * - the provider account: NVIDIA's ~40 requests a minute cover every model on the key; OpenRouter
 *   also has a daily cap and counts failed attempts;
 * - each role's share of a model: roles.yaml gives the reviewer 18 a minute of GLM-5.3 and the
 *   reasoner 4, so bulk work can't starve the live reviews.
 *
 * Provider headers tighten the budget at run time: a reported "0 remaining" or a Retry-After blocks
 * the provider or model until the reset, whichever is stricter than our own count.
 */

export type Clock = () => number;

const MINUTE = 60_000;
const DAY = 86_400_000;

class SlidingWindow {
  private readonly events: number[] = [];

  constructor(
    readonly limit: number,
    readonly ms: number,
  ) {}

  private prune(now: number): void {
    while (this.events.length > 0 && (this.events[0] as number) <= now - this.ms) this.events.shift();
  }

  used(now: number): number {
    this.prune(now);
    return this.events.length;
  }

  /** 0 when a call may go now, else how long until a slot frees up. */
  waitMs(now: number): number {
    this.prune(now);
    if (this.events.length < this.limit) return 0;
    return (this.events[this.events.length - this.limit] as number) + this.ms - now;
  }

  add(now: number): void {
    this.events.push(now);
  }
}

export interface Reservation {
  ok: boolean;
  waitMs: number;
  reason?: string | undefined;
}

export interface QuotaSnapshot {
  provider: string;
  minute: { used: number; limit?: number | undefined };
  day: { used: number; limit?: number | undefined };
  blockedUntil?: string | undefined;
  remainingReported?: number | undefined;
}

/** Parses "2m59.56s", "1h2m", "850ms", "12.5s" or plain seconds into milliseconds. */
export function parseDuration(text: string): number | undefined {
  const t = text.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t) * 1000);
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0;
  let matched = false;
  for (const m of t.matchAll(re)) {
    matched = true;
    const n = Number(m[1]);
    total += m[2] === "h" ? n * 3_600_000 : m[2] === "m" ? n * MINUTE : m[2] === "s" ? n * 1000 : n;
  }
  return matched ? Math.round(total) : undefined;
}

export class QuotaTracker {
  private readonly windows = new Map<string, SlidingWindow>();
  private readonly blocked = new Map<string, number>();
  private readonly reported = new Map<string, number>();

  constructor(
    private readonly registry: RoleRegistry,
    private readonly clock: Clock = Date.now,
  ) {}

  private window(key: string, limit: number, ms: number): SlidingWindow {
    const k = `${key}|${ms}`;
    let w = this.windows.get(k);
    if (!w || w.limit !== limit) {
      w = new SlidingWindow(limit, ms);
      this.windows.set(k, w);
    }
    return w;
  }

  private windowsFor(role: string, c: CandidateDef): Array<[string, SlidingWindow]> {
    const p = this.registry.providers[c.provider];
    const out: Array<[string, SlidingWindow]> = [];
    if (p?.accountRpm)
      out.push([`${c.provider} account per minute`, this.window(c.provider, p.accountRpm, MINUTE)]);
    if (p?.accountRpd)
      out.push([`${c.provider} account per day`, this.window(c.provider, p.accountRpd, DAY)]);
    const own = `${role}|${c.provider}|${c.model}`;
    if (c.rpm) out.push([`${c.model} for ${role} per minute`, this.window(own, c.rpm, MINUTE)]);
    if (c.rpd) out.push([`${c.model} for ${role} per day`, this.window(own, c.rpd, DAY)]);
    return out;
  }

  /** Takes a slot for one call if every budget allows it now. */
  reserve(role: string, c: CandidateDef): Reservation {
    const now = this.clock();
    let wait = 0;
    let reason: string | undefined;
    for (const key of [c.provider, `${c.provider}|${c.model}`]) {
      const until = this.blocked.get(key) ?? 0;
      if (until > now && until - now > wait) {
        wait = until - now;
        reason = `${key.replace("|", " ")} reported its limit reached`;
      }
    }
    const windows = this.windowsFor(role, c);
    for (const [name, w] of windows) {
      const ms = w.waitMs(now);
      if (ms > wait) {
        wait = ms;
        reason = `${name} budget (${w.limit}) used up`;
      }
    }
    if (wait > 0) return { ok: false, waitMs: wait, reason };
    for (const [, w] of windows) w.add(now);
    return { ok: true, waitMs: 0 };
  }

  /**
   * Reads rate-limit headers after a response (any status). Where the provider's budget covers the
   * whole account (NVIDIA, OpenRouter), a 429 or an exhausted count pauses every model on it, so
   * the next model on the same account doesn't earn a second 429; elsewhere (Groq) only the model.
   */
  observe(c: CandidateDef, status: number, headers: Headers): void {
    const now = this.clock();
    const p = this.registry.providers[c.provider];
    const scope = p?.accountRpm || p?.accountRpd ? c.provider : `${c.provider}|${c.model}`;
    // Through the LiteLLM gateway the provider's headers arrive prefixed with "llm_provider-".
    const header = (name: string) => headers.get(name) ?? headers.get(`llm_provider-${name}`);
    const retryAfter = header("retry-after");
    if (status === 429) {
      const ms = (retryAfter && parseDuration(retryAfter)) || MINUTE;
      this.block(scope, now + ms);
    }
    const remaining = header("x-ratelimit-remaining-requests") ?? header("x-ratelimit-remaining");
    if (remaining !== null && /^\d+$/.test(remaining)) {
      this.reported.set(c.provider, Number(remaining));
      if (Number(remaining) === 0) {
        const reset = header("x-ratelimit-reset-requests") ?? header("x-ratelimit-reset");
        let until = now + MINUTE;
        if (reset) {
          // OpenRouter sends an epoch in milliseconds; Groq a duration such as "2m59.56s".
          const n = Number(reset);
          until = Number.isFinite(n) && n > 1e12 ? n : now + (parseDuration(reset) ?? MINUTE);
        }
        this.block(scope, until);
      }
    }
  }

  /** OpenRouter's GET /api/v1/key: a key with no credit left is blocked until the next UTC day. */
  observeOpenRouterKey(info: { data?: { limit_remaining?: number | null; is_free_tier?: boolean } }): void {
    const left = info.data?.limit_remaining;
    if (typeof left === "number" && left <= 0) {
      const now = this.clock();
      const tomorrow = Math.ceil((now + 1) / DAY) * DAY;
      this.block("openrouter", tomorrow);
    }
  }

  private block(key: string, until: number): void {
    if ((this.blocked.get(key) ?? 0) < until) this.blocked.set(key, until);
  }

  snapshot(): QuotaSnapshot[] {
    const now = this.clock();
    return Object.values(this.registry.providers).map((p) => {
      const minute = this.windows.get(`${p.name}|${MINUTE}`);
      const day = this.windows.get(`${p.name}|${DAY}`);
      const until = this.blocked.get(p.name);
      return {
        provider: p.name,
        minute: { used: minute?.used(now) ?? 0, limit: p.accountRpm },
        day: { used: day?.used(now) ?? 0, limit: p.accountRpd },
        ...(until && until > now ? { blockedUntil: new Date(until).toISOString() } : {}),
        ...(this.reported.has(p.name) ? { remainingReported: this.reported.get(p.name) } : {}),
      };
    });
  }
}
