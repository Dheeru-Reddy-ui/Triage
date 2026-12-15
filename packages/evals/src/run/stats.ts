/** Statistics from docs/metrics.md: Wilson intervals, exact McNemar, seeded bootstrap. */

export const Z95 = 1.959964;

export interface Proportion {
  k: number;
  n: number;
  /** k / n, or null when nothing was eligible. */
  value: number | null;
  /** Wilson score interval at 95%. */
  low: number | null;
  high: number | null;
}

export function wilson(k: number, n: number, z = Z95): Proportion {
  if (n === 0) return { k, n, value: null, low: null, high: null };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { k, n, value: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

function logChoose(n: number, k: number): number {
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i);
  return s;
}

/** Exact two-sided McNemar test on b and c discordant pairs (binomial, p = 0.5). */
export function mcnemarExact(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let tail = 0;
  for (let i = 0; i <= k; i++) tail += Math.exp(logChoose(n, i) - n * Math.LN2);
  return Math.min(1, 2 * tail);
}

/** mulberry32: small seeded PRNG for reproducible bootstrap. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const BOOTSTRAP_SEED = 20261215;

/** Percentile bootstrap interval of a statistic over resampled indices. */
export function bootstrap(
  n: number,
  stat: (idx: number[]) => number,
  resamples = 2000,
  seed = BOOTSTRAP_SEED,
): { low: number; high: number } {
  const rnd = prng(seed);
  const values: number[] = [];
  for (let r = 0; r < resamples; r++) {
    const idx = Array.from({ length: n }, () => Math.floor(rnd() * n));
    const v = stat(idx);
    if (Number.isFinite(v)) values.push(v);
  }
  values.sort((a, b) => a - b);
  const at = (q: number) =>
    values[Math.min(values.length - 1, Math.max(0, Math.floor(q * values.length)))] ?? Number.NaN;
  return { low: at(0.025), high: at(0.975) };
}
