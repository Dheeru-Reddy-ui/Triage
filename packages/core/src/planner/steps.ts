import { nextTurn } from "../abap/workspace";

/**
 * Long computations of the planner and the simulator are generators that yield after each expensive
 * step (one transport's needs, one review). A script runs them to the end at once; a server runs them
 * a step per turn of the event loop, so other requests are answered in between.
 */
export type Steps<T> = Generator<void, T, void>;

/** An `AbortSignal`, as far as a run needs one (core has no runtime types). */
export interface StopSignal {
  readonly aborted: boolean;
  throwIfAborted(): void;
}

export interface StepOptions {
  /** Stops the run at the next step once aborted. */
  signal?: StopSignal | undefined;
  /**
   * The share of the time the run may take, above 0 and at most 1 (the default: a step every turn).
   * At 0.5 a background run rests as long as each step took, so the requests it shares a server
   * with get at least half of it, however many times each waits for the event loop.
   */
  duty?: number | undefined;
}

/** Runs the steps to the end at once. */
export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

const g = globalThis as {
  setTimeout?: (cb: () => void, ms: number) => unknown;
  performance?: { now(): number };
};
const clock = () => g.performance?.now() ?? Date.now();
const rest = (ms: number) =>
  new Promise<void>((resolve) => {
    if (g.setTimeout) g.setTimeout(resolve, ms);
    else resolve();
  });

/** Runs the steps with the event loop turning between them (see `StepOptions`). */
export async function runStepsAsync<T>(steps: Steps<T>, opts: StepOptions = {}): Promise<T> {
  const duty = Math.min(1, Math.max(0.05, opts.duty ?? 1));
  for (;;) {
    opts.signal?.throwIfAborted();
    const started = clock();
    const r = steps.next();
    if (r.done) return r.value;
    const took = clock() - started;
    if (duty < 1 && took > 1) await rest((took * (1 - duty)) / duty);
    else await nextTurn();
  }
}
