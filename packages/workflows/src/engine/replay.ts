import {
  ActivityFailure,
  type ActivityOptions,
  ChildFailure,
  type Failure,
  NonDeterminismError,
  toFailure,
  type WorkflowContext,
  type WorkflowFn,
} from "../context";
import type { HistoryEvent } from "./history";

/** What one workflow task asks the engine to do next. */
export type Command =
  | { kind: "activity"; seq: number; name: string; input: unknown; opts: ActivityOptions }
  | { kind: "timer"; seq: number; fireAt: number }
  | { kind: "cancel_timer"; seq: number }
  | { kind: "child"; seq: number; childType: string; childId: string; input: unknown };

export type Outcome = { ok: true; result: unknown } | { ok: false; error: Failure };

export interface TaskResult {
  /** Commands the history doesn't record yet, in the order the workflow made them. */
  commands: Command[];
  /** Set once the workflow function has returned or thrown. */
  outcome?: Outcome | undefined;
}

type Settle = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

interface Condition {
  ready: () => boolean;
  resolve: (v: boolean) => void;
  timerSeq?: number | undefined;
  done: boolean;
}

/** Lets every pending continuation run: microtasks drain before the next macrotask. */
const settle = () => new Promise<void>((r) => setImmediate(r));

/** FNV-1a, for ids that only have to be unique within a run and the same on every replay. */
function fnv(s: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Runs a workflow function over a run's history, the way it ran the first time: it starts the
 * function, then hands it each recorded event in order (resolving the activity, timer or child it
 * waits on, or calling a signal handler) and lets it continue after each. Every call the function
 * makes must match what the history recorded at that point; calls past the end of the history are
 * the new commands.
 */
export async function replay(
  runId: string,
  fn: WorkflowFn,
  history: readonly HistoryEvent[],
): Promise<TaskResult> {
  const first = history[0];
  if (first?.type !== "started") throw new Error(`run ${runId} has no started event`);

  let now = first.at;
  let seq = 0;
  let ids = 0;
  const made = new Map<number, Command>();
  const waiting = new Map<number, Settle>();
  const handlers = new Map<string, (p: unknown) => void>();
  const buffered: Array<{ name: string; payload: unknown }> = [];
  const conditions: Condition[] = [];
  const cancelled = new Set<number>();
  const recorded = new Set<number>();
  const recordedCancels = new Set<number>();
  for (const e of history) {
    if (e.type === "activity_scheduled" || e.type === "timer_started" || e.type === "child_started")
      recorded.add(e.seq);
    if (e.type === "timer_cancelled") recordedCancels.add(e.seq);
  }
  let outcome: Outcome | undefined;
  let fault: Error | undefined;

  const issue = (cmd: Command): Promise<unknown> => {
    const p = new Promise((resolve, reject) => {
      made.set(cmd.seq, cmd);
      waiting.set(cmd.seq, { resolve, reject });
    });
    // A workflow may await a call some time after making it; its failure is the workflow's to see
    // then, not an unhandled rejection now.
    p.catch(() => {});
    return p;
  };

  const deliver = (name: string, payload: unknown) => {
    const h = handlers.get(name);
    if (h) h(payload);
    else buffered.push({ name, payload });
  };

  const cancelTimer = (timerSeq: number) => {
    if (cancelled.has(timerSeq)) return;
    cancelled.add(timerSeq);
    waiting.delete(timerSeq);
    made.set(-timerSeq, { kind: "cancel_timer", seq: timerSeq });
  };

  /** Resolves every condition that now holds; true if any did. */
  const checkConditions = (): boolean => {
    let any = false;
    for (const c of conditions) {
      if (c.done || !c.ready()) continue;
      c.done = true;
      any = true;
      if (c.timerSeq !== undefined) cancelTimer(c.timerSeq);
      c.resolve(true);
    }
    return any;
  };

  const ctx: WorkflowContext = {
    runId,
    now: () => now,
    activity: <O>(name: string, input: unknown, opts: ActivityOptions = {}) =>
      issue({ kind: "activity", seq: ++seq, name, input, opts }) as Promise<O>,
    sleepUntil: async (at: number) => {
      if (at <= now) return;
      await issue({ kind: "timer", seq: ++seq, fireAt: at });
    },
    waitUntil: (ready: () => boolean, until?: number) => {
      if (ready()) return Promise.resolve(true);
      if (until !== undefined && until <= now) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const c: Condition = { ready, resolve, done: false };
        if (until !== undefined) {
          const s = ++seq;
          c.timerSeq = s;
          made.set(s, { kind: "timer", seq: s, fireAt: until });
          waiting.set(s, {
            resolve: () => {
              if (c.done) return;
              c.done = true;
              resolve(false);
            },
            reject: () => {},
          });
        }
        conditions.push(c);
      });
    },
    onSignal: <P>(name: string, handler: (payload: P) => void) => {
      handlers.set(name, handler as (p: unknown) => void);
      for (let i = 0; i < buffered.length; ) {
        const b = buffered[i];
        if (b && b.name === name) {
          buffered.splice(i, 1);
          handler(b.payload as P);
        } else i++;
      }
    },
    child: <O>(childType: string, childId: string, input: unknown) =>
      issue({ kind: "child", seq: ++seq, childType, childId, input }) as Promise<O>,
    uuid: () => {
      const n = ++ids;
      const h = [fnv(runId, n), fnv(runId, n * 31 + 7), fnv(runId, n * 131 + 17), fnv(runId, n * 1031 + 71)]
        .map((x) => x.toString(16).padStart(8, "0"))
        .join("");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    },
  };

  fn(ctx, first.input).then(
    (result) => {
      outcome = { ok: true, result };
    },
    (e: unknown) => {
      outcome = { ok: false, error: toFailure(e) };
    },
  );

  const run = async () => {
    await settle();
    while (checkConditions()) await settle();
  };
  await run();

  const expect = (s: number, kind: Command["kind"], name: string | undefined, at: string) => {
    const cmd = made.get(s);
    const actual = cmd?.kind === "activity" ? cmd.name : cmd?.kind === "child" ? cmd.childType : undefined;
    if (!cmd || cmd.kind !== kind || (name !== undefined && actual !== name))
      fault ??= new NonDeterminismError(
        `${runId}: history has ${kind} ${name ?? ""} #${s} ${at}; the workflow made ${cmd ? `${cmd.kind} ${actual ?? ""}` : "no call"}`.replace(
          /\s+/g,
          " ",
        ),
      );
  };

  for (let i = 1; i < history.length && !fault; i++) {
    const e = history[i];
    if (!e) continue;
    switch (e.type) {
      case "activity_scheduled":
        expect(e.seq, "activity", e.name, `(event ${i})`);
        continue;
      case "timer_started":
        expect(e.seq, "timer", undefined, `(event ${i})`);
        continue;
      case "child_started":
        expect(e.seq, "child", e.childType, `(event ${i})`);
        continue;
      case "timer_cancelled":
      case "activity_attempt":
      case "activity_retry":
      case "completed":
      case "failed":
        continue;
    }
    now = e.at;
    switch (e.type) {
      case "activity_completed":
      case "child_completed":
        waiting.get(e.seq)?.resolve(e.result);
        waiting.delete(e.seq);
        break;
      case "activity_failed": {
        const cmd = made.get(e.seq);
        waiting
          .get(e.seq)
          ?.reject(new ActivityFailure(cmd?.kind === "activity" ? cmd.name : "activity", e.error));
        waiting.delete(e.seq);
        break;
      }
      case "child_failed": {
        const cmd = made.get(e.seq);
        waiting.get(e.seq)?.reject(new ChildFailure(cmd?.kind === "child" ? cmd.childId : "child", e.error));
        waiting.delete(e.seq);
        break;
      }
      case "timer_fired":
        if (!cancelled.has(e.seq)) waiting.get(e.seq)?.resolve(undefined);
        waiting.delete(e.seq);
        break;
      case "signal":
        deliver(e.name, e.payload);
        break;
    }
    await run();
  }
  if (fault) throw fault;

  const commands = [...made.entries()]
    .filter(([k, c]) => (c.kind === "cancel_timer" ? !recordedCancels.has(c.seq) : !recorded.has(k)))
    // Commands in the order they were made; a cancellation sorts with the seq it cancels, after it.
    .sort(([a], [b]) => Math.abs(a) - Math.abs(b) || b - a)
    .map(([, c]) => c);
  return { commands, outcome };
}
