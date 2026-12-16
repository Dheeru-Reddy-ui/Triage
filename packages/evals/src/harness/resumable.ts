import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * The core of EvalRunWorkflow (plan P5, E.5): a long eval run that keeps its state on disk, holds
 * hosted calls under a rate, stops when the day's quota is spent and carries on from where it
 * stopped on the next run. P8 wraps it in a Temporal workflow whose timer sleeps until the quota
 * resets; until then a nightly job simply calls it again.
 */

export type CaseStatus = "pending" | "done" | "failed";

export interface CaseState<R> {
  status: CaseStatus;
  attempts: number;
  result?: R | undefined;
  error?: string | undefined;
}

export interface RunState<R> {
  id: string;
  createdAt: string;
  updatedAt: string;
  /** UTC day the call count belongs to; a new day starts from zero. */
  day: string;
  callsToday: number;
  cases: Record<string, CaseState<R>>;
}

/** One case's outcome: a result, or deferred because the providers' quota ran out mid-case. */
export type CaseRun<R> = { result: R; calls: number } | { deferred: true; calls: number };

export interface ResumableOptions<C, R> {
  statePath: string;
  runId: string;
  cases: ReadonlyArray<{ id: string; input: C }>;
  run: (input: C) => Promise<CaseRun<R>>;
  /** Hosted calls allowed per UTC day across the run. */
  dailyCalls: number;
  /** Calls one case usually takes, to stop before a case that wouldn't fit in today's quota. */
  callsPerCase: number;
  /** Calls per minute (NVIDIA's free tier allows 40; the plan runs at 35). */
  rpm: number;
  maxAttempts?: number;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ResumableResult<R> {
  done: number;
  failed: number;
  pending: number;
  /** Set when the run stopped for the day's quota: when it may continue. */
  pausedUntil?: string | undefined;
  callsToday: number;
  results: Record<string, R>;
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const nextUtcMidnight = (ms: number) => {
  const d = new Date(ms);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
};

function load<R>(path: string, id: string, now: number): RunState<R> {
  if (existsSync(path)) {
    const s = JSON.parse(readFileSync(path, "utf8")) as RunState<R>;
    if (s.id !== id) throw new Error(`${path} holds run ${s.id}, not ${id}`);
    return s;
  }
  const at = new Date(now).toISOString();
  return { id, createdAt: at, updatedAt: at, day: utcDay(now), callsToday: 0, cases: {} };
}

function save<R>(path: string, state: RunState<R>): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`);
  renameSync(tmp, path);
}

export async function runResumable<C, R>(opts: ResumableOptions<C, R>): Promise<ResumableResult<R>> {
  const clock = opts.clock ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxAttempts = opts.maxAttempts ?? 3;
  const state = load<R>(opts.statePath, opts.runId, clock());
  for (const c of opts.cases) state.cases[c.id] ??= { status: "pending", attempts: 0 };
  const window: number[] = []; // times of recent calls, for the per-minute rate
  let pausedUntil: string | undefined;

  for (const c of opts.cases) {
    const cs = state.cases[c.id] as CaseState<R>;
    if (cs.status !== "pending") continue;
    const now = clock();
    if (state.day !== utcDay(now)) {
      state.day = utcDay(now);
      state.callsToday = 0;
    }
    if (state.callsToday + opts.callsPerCase > opts.dailyCalls) {
      pausedUntil = nextUtcMidnight(now);
      break;
    }
    // Wait until the last minute's calls leave room for this case.
    for (;;) {
      const t = clock();
      while (window.length > 0 && (window[0] as number) <= t - 60_000) window.shift();
      if (window.length + opts.callsPerCase <= opts.rpm || window.length === 0) break;
      await sleep((window[0] as number) + 60_000 - t);
    }
    cs.attempts++;
    try {
      const r = await opts.run(c.input);
      const t = clock();
      for (let i = 0; i < r.calls; i++) window.push(t);
      state.callsToday += r.calls;
      if ("deferred" in r) {
        // The providers ran out mid-case: not the case's fault, and nothing more fits today.
        cs.attempts--;
        pausedUntil = nextUtcMidnight(t);
        state.updatedAt = new Date(t).toISOString();
        save(opts.statePath, state);
        break;
      }
      cs.status = "done";
      cs.result = r.result;
      cs.error = undefined;
    } catch (e) {
      cs.error = e instanceof Error ? e.message : String(e);
      if (cs.attempts >= maxAttempts) cs.status = "failed";
    }
    state.updatedAt = new Date(clock()).toISOString();
    save(opts.statePath, state);
  }
  save(opts.statePath, state);

  const all = Object.entries(state.cases).filter(([id]) => opts.cases.some((c) => c.id === id));
  const results: Record<string, R> = {};
  for (const [id, cs] of all) if (cs.status === "done" && cs.result !== undefined) results[id] = cs.result;
  return {
    done: all.filter(([, cs]) => cs.status === "done").length,
    failed: all.filter(([, cs]) => cs.status === "failed").length,
    pending: all.filter(([, cs]) => cs.status === "pending").length,
    pausedUntil,
    callsToday: state.callsToday,
    results,
  };
}
