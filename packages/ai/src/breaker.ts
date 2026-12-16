import type { Clock } from "./quota";

/**
 * Circuit breakers per provider and per model. Repeated server errors or timeouts open a model's
 * breaker for a cooldown that doubles on each failed trial; an authentication failure (a revoked or
 * wrong key) opens the whole provider at once, since every model on it shares the key.
 */

export type BreakerState = "closed" | "open" | "half-open";

interface Entry {
  failures: number;
  openUntil: number;
  cooldownMs: number;
  trial: boolean;
}

export interface BreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  maxCooldownMs?: number;
  authCooldownMs?: number;
}

export class CircuitBreaker {
  private readonly entries = new Map<string, Entry>();
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly authCooldownMs: number;

  constructor(
    opts: BreakerOptions = {},
    private readonly clock: Clock = Date.now,
  ) {
    this.threshold = opts.failureThreshold ?? 3;
    this.cooldownMs = opts.cooldownMs ?? 60_000;
    this.maxCooldownMs = opts.maxCooldownMs ?? 30 * 60_000;
    this.authCooldownMs = opts.authCooldownMs ?? 15 * 60_000;
  }

  private entry(key: string): Entry {
    let e = this.entries.get(key);
    if (!e) {
      e = { failures: 0, openUntil: 0, cooldownMs: this.cooldownMs, trial: false };
      this.entries.set(key, e);
    }
    return e;
  }

  state(key: string): BreakerState {
    const e = this.entries.get(key);
    if (!e || e.openUntil === 0) return "closed";
    return this.clock() < e.openUntil ? "open" : "half-open";
  }

  /** Whether a call may go: closed, or half-open and no trial call is out yet. */
  allows(provider: string, model: string): { ok: boolean; reason?: string } {
    const keys = [provider, `${provider}|${model}`];
    const label = (key: string) => key.replace("|", " ");
    for (const key of keys)
      if (this.state(key) === "open") return { ok: false, reason: `${label(key)} circuit open` };
    for (const key of keys)
      if (this.state(key) === "half-open" && this.entry(key).trial)
        return { ok: false, reason: `${label(key)} trial call in progress` };
    for (const key of keys) if (this.state(key) === "half-open") this.entry(key).trial = true;
    return { ok: true };
  }

  success(provider: string, model: string): void {
    for (const key of [provider, `${provider}|${model}`]) this.entries.delete(key);
  }

  failure(provider: string, model: string, kind: "auth" | "transient"): void {
    const now = this.clock();
    const providerEntry = this.entries.get(provider);
    if (providerEntry) providerEntry.trial = false;
    if (kind === "auth") {
      const e = this.entry(provider);
      e.openUntil = now + this.authCooldownMs;
      e.trial = false;
      return;
    }
    const key = `${provider}|${model}`;
    const e = this.entry(key);
    const wasTrial = e.trial;
    e.trial = false;
    e.failures++;
    if (wasTrial) {
      e.cooldownMs = Math.min(this.maxCooldownMs, e.cooldownMs * 2);
      e.openUntil = now + e.cooldownMs;
    } else if (e.failures >= this.threshold) {
      e.openUntil = now + e.cooldownMs;
    }
  }
}
