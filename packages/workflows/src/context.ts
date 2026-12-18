/**
 * What a workflow may do (ADR-023). A workflow is a deterministic async function of its input and of
 * what this context hands it: time, ids, waits, signals, activities and child workflows. Given the same
 * history it makes the same calls in the same order, so an engine can rebuild its state after a crash
 * by running it again over the history. TRiage's engine (`../engine`) and Temporal both run it.
 *
 * Inside a workflow: no `Date`, no `Math.random`, no I/O and no imports that do any. Every side
 * effect is an activity.
 */

export interface ActivityOptions {
  /** Idempotency key the activity applies its effect under, once; default `<run id>:<seq>`. */
  key?: string | undefined;
  /** Attempts before the failure reaches the workflow (default 3). */
  maxAttempts?: number | undefined;
  /** Delay before the first retry; it doubles with each attempt (default 1 s). */
  backoffMs?: number | undefined;
  /** Time limit for one attempt (default 60 s). */
  timeoutMs?: number | undefined;
}

export interface WorkflowContext {
  readonly runId: string;
  /** The time of the event the workflow is handling: the same on every replay. */
  now(): number;
  activity<O = unknown>(name: string, input: unknown, opts?: ActivityOptions): Promise<O>;
  /** Durable timer: resolves at `at` (at once if it has passed). */
  sleepUntil(at: number): Promise<void>;
  /** Resolves true as soon as `ready()` holds, or false when `until` passes first. */
  waitUntil(ready: () => boolean, until?: number): Promise<boolean>;
  /** Signals arrive in order; ones sent before the handler exists wait for it. */
  onSignal<P = unknown>(name: string, handler: (payload: P) => void): void;
  /** Starts a child workflow with its own history and waits for its result. */
  child<O = unknown>(type: string, id: string, input: unknown): Promise<O>;
  /** A deterministic id, unique within the run. */
  uuid(): string;
}

// biome-ignore lint/suspicious/noExplicitAny: workflow functions are registered by name, input untyped.
export type WorkflowFn<I = any, O = any> = (ctx: WorkflowContext, input: I) => Promise<O>;

/** A failure as history keeps it. */
export interface Failure {
  name: string;
  message: string;
  /** Set when no retry can help: bad input, a refused operation. */
  nonRetryable?: boolean | undefined;
}

/** An activity failed for good: its attempts ran out, or it said a retry can't help. */
export class ActivityFailure extends Error {
  override name = "ActivityFailure";
  constructor(
    readonly activity: string,
    readonly failure: Failure,
  ) {
    super(`${activity}: ${failure.message}`);
  }
}

/** A child workflow failed. */
export class ChildFailure extends Error {
  override name = "ChildFailure";
  constructor(
    readonly childId: string,
    readonly failure: Failure,
  ) {
    super(`${childId}: ${failure.message}`);
  }
}

/** Throw from an activity when retrying can't help; the workflow sees it at once. */
export class NonRetryableError extends Error {
  override name = "NonRetryableError";
}

/** The workflow made different calls than its history records: its code changed under a running run. */
export class NonDeterminismError extends Error {
  override name = "NonDeterminismError";
}

export function toFailure(e: unknown): Failure {
  if (e instanceof Error)
    return { name: e.name, message: e.message, nonRetryable: e instanceof NonRetryableError || undefined };
  return { name: "Error", message: String(e) };
}
