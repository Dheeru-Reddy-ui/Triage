import type { ActivityOptions, Failure } from "../context";

/**
 * A run's history: append-only, in the order things happened. The workflow function sees the
 * results, signals and timers; `activity_attempt` and `activity_retry` are the engine's own notes
 * on activity attempts, which a replay skips.
 */
export type HistoryEvent =
  | { type: "started"; at: number; input: unknown }
  | {
      type: "activity_scheduled";
      at: number;
      seq: number;
      name: string;
      input: unknown;
      key: string;
      opts: ActivityOptions;
    }
  | { type: "activity_attempt"; at: number; seq: number; attempt: number }
  | { type: "activity_retry"; at: number; seq: number; attempt: number; retryAt: number; error: Failure }
  | { type: "activity_completed"; at: number; seq: number; result: unknown }
  | { type: "activity_failed"; at: number; seq: number; error: Failure }
  | { type: "timer_started"; at: number; seq: number; fireAt: number }
  | { type: "timer_fired"; at: number; seq: number }
  | { type: "timer_cancelled"; at: number; seq: number }
  | { type: "signal"; at: number; name: string; payload: unknown }
  | { type: "child_started"; at: number; seq: number; childType: string; childId: string; input: unknown }
  | { type: "child_completed"; at: number; seq: number; result: unknown }
  | { type: "child_failed"; at: number; seq: number; error: Failure }
  | { type: "completed"; at: number; result: unknown }
  | { type: "failed"; at: number; error: Failure };

export type EventType = HistoryEvent["type"];

/** Events the workflow reacts to: once one is appended, the run needs a workflow task. */
export const TRIGGERS: ReadonlySet<EventType> = new Set([
  "activity_completed",
  "activity_failed",
  "timer_fired",
  "signal",
  "child_completed",
  "child_failed",
]);

export interface PendingActivity {
  seq: number;
  name: string;
  input: unknown;
  key: string;
  opts: ActivityOptions;
  /** Attempts started so far. */
  attempts: number;
  /** When the next attempt may start: now, or after a retry's backoff. */
  readyAt: number;
  /** An attempt started and nothing came of it: the worker running it stopped. */
  lost: boolean;
}

export interface PendingTimer {
  seq: number;
  fireAt: number;
}

export interface PendingChild {
  seq: number;
  childType: string;
  childId: string;
  input: unknown;
}

/** What a history still waits for. */
export function pendingOf(events: readonly HistoryEvent[]): {
  activities: PendingActivity[];
  timers: PendingTimer[];
  children: PendingChild[];
  closed: boolean;
} {
  const activities = new Map<number, PendingActivity>();
  const timers = new Map<number, PendingTimer>();
  const children = new Map<number, PendingChild>();
  let closed = false;
  for (const e of events) {
    switch (e.type) {
      case "activity_scheduled":
        activities.set(e.seq, {
          seq: e.seq,
          name: e.name,
          input: e.input,
          key: e.key,
          opts: e.opts,
          attempts: 0,
          readyAt: e.at,
          lost: false,
        });
        break;
      case "activity_attempt": {
        const a = activities.get(e.seq);
        if (a) {
          a.attempts = e.attempt;
          a.lost = true;
        }
        break;
      }
      case "activity_retry": {
        const a = activities.get(e.seq);
        if (a) {
          a.readyAt = e.retryAt;
          a.lost = false;
        }
        break;
      }
      case "activity_completed":
      case "activity_failed":
        activities.delete(e.seq);
        break;
      case "timer_started":
        timers.set(e.seq, { seq: e.seq, fireAt: e.fireAt });
        break;
      case "timer_fired":
      case "timer_cancelled":
        timers.delete(e.seq);
        break;
      case "child_started":
        children.set(e.seq, { seq: e.seq, childType: e.childType, childId: e.childId, input: e.input });
        break;
      case "child_completed":
      case "child_failed":
        children.delete(e.seq);
        break;
      case "completed":
      case "failed":
        closed = true;
        break;
    }
  }
  return {
    activities: [...activities.values()],
    timers: [...timers.values()],
    children: [...children.values()],
    closed,
  };
}
