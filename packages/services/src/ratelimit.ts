/**
 * Sliding-window rate limits (plan P6): per API token, per user and per address. A sliding-window
 * counter weighs the previous fixed window by how much of it still overlaps the sliding one, so a
 * burst at a window boundary can't double the rate, and it keeps two numbers per key instead of a log.
 * In memory for one API process; P7's Valkey takes over when there are several.
 */
export interface RateDecision {
  ok: boolean;
  limit: number;
  remaining: number;
  /** When the current fixed window ends. */
  resetMs: number;
  /** How long to wait before a retry can succeed (0 when ok). */
  retryAfterMs: number;
}

interface Window {
  start: number;
  current: number;
  previous: number;
}

export class SlidingWindowLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly maxKeys = 100_000,
  ) {}

  hit(key: string, limit: number, windowMs = 60_000): RateDecision {
    const now = this.clock();
    const start = Math.floor(now / windowMs) * windowMs;
    let w = this.windows.get(key);
    if (!w) {
      if (this.windows.size >= this.maxKeys) this.evict(now, windowMs);
      w = { start, current: 0, previous: 0 };
      this.windows.set(key, w);
    } else if (w.start !== start) {
      // One window later, the current count becomes the previous one; any later, both are stale.
      w.previous = w.start === start - windowMs ? w.current : 0;
      w.current = 0;
      w.start = start;
    }
    const overlap = 1 - (now - start) / windowMs;
    const estimate = w.previous * overlap + w.current;
    if (estimate + 1 > limit) {
      // The estimate falls as the previous window slides out; with no previous weight left, wait for the
      // next window.
      const excess = estimate + 1 - limit;
      const wait =
        w.previous > 0 && excess <= w.previous * overlap
          ? Math.ceil((excess / w.previous) * windowMs)
          : start + windowMs - now;
      return { ok: false, limit, remaining: 0, resetMs: start + windowMs, retryAfterMs: Math.max(1, wait) };
    }
    w.current++;
    return {
      ok: true,
      limit,
      remaining: Math.max(0, Math.floor(limit - (estimate + 1))),
      resetMs: start + windowMs,
      retryAfterMs: 0,
    };
  }

  private evict(now: number, windowMs: number) {
    for (const [k, w] of this.windows) if (w.start < now - 2 * windowMs) this.windows.delete(k);
    if (this.windows.size >= this.maxKeys) this.windows.clear();
  }
}
