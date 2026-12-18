import { randomUUID } from "node:crypto";
import { type Failure, NonDeterminismError, NonRetryableError, toFailure, type WorkflowFn } from "../context";
import { type Clock, systemClock } from "./clock";
import { type HistoryEvent, type PendingActivity, pendingOf, TRIGGERS } from "./history";
import { replay } from "./replay";
import { type RunRecord, type RunRef, StaleHistory, type WorkflowStore } from "./store";

export interface ActivityInfo {
  runId: string;
  workspaceId: string;
  seq: number;
  /** The key to apply the activity's effect under: a retry after a crash carries the same one. */
  key: string;
  attempt: number;
  /** Engine time when the attempt started. */
  now: number;
  /** Aborted when the attempt runs out of time. */
  signal: AbortSignal;
}

// biome-ignore lint/suspicious/noExplicitAny: activities are registered by name, their input untyped.
export type ActivityFn = (input: any, info: ActivityInfo) => Promise<unknown>;

export interface EngineOptions {
  store: WorkflowStore;
  workflows: Record<string, WorkflowFn>;
  activities: Record<string, ActivityFn>;
  clock?: Clock | undefined;
  /** This worker's name in leases. */
  owner?: string | undefined;
  /** How long a lease lasts without renewal (wall-clock ms); a stopped worker's runs wait this long. */
  leaseMs?: number | undefined;
  /** Called after a run's history grows, for live screens. */
  onChange?: ((ref: RunRef, run: RunRecord | undefined) => void) | undefined;
  log?: ((msg: string, data?: Record<string, unknown>) => void) | undefined;
}

export class RunNotFound extends Error {
  override name = "RunNotFound";
}
export class RunClosed extends Error {
  override name = "RunClosed";
}

/** Defaults Temporal also uses, roughly: a minute an attempt, three attempts, backoff from 1 s. */
const DEFAULT_TIMEOUT = 60_000;
const DEFAULT_ATTEMPTS = 3;
const DEFAULT_BACKOFF = 1_000;

/**
 * TRiage's durable workflow engine (ADR-023): Temporal's model on the database the app already has.
 * Each run is an append-only history. A workflow task replays the history through the workflow
 * function and appends the calls it makes next; activities run with the run's lease held, each
 * attempt recorded before it starts, so a worker that dies mid-activity leaves a history another
 * worker can finish: it retries the attempt under the same idempotency key.
 */
export class Engine {
  readonly clock: Clock;
  readonly owner: string;
  private readonly leaseMs: number;
  private wakeUp: (() => void) | undefined;

  constructor(private readonly o: EngineOptions) {
    this.clock = o.clock ?? systemClock;
    this.owner = o.owner ?? `worker-${randomUUID().slice(0, 8)}`;
    this.leaseMs = o.leaseMs ?? 30_000;
  }

  /** Starts a run; false if one with this id exists (starting is idempotent). */
  async start(ref: RunRef, type: string, input: unknown): Promise<boolean> {
    if (!this.o.workflows[type]) throw new Error(`no workflow type ${type}`);
    const created = await this.o.store.create({ ...ref, type, input, at: this.clock.now() });
    if (created) this.wake();
    return created;
  }

  async signal(ref: RunRef, name: string, payload: unknown): Promise<void> {
    const run = await this.o.store.get(ref);
    if (!run) throw new RunNotFound(`no run ${ref.id}`);
    if (run.status !== "running") throw new RunClosed(`run ${ref.id} is ${run.status}`);
    const at = this.clock.now();
    await this.o.store.append(ref, [{ type: "signal", at, name, payload: payload ?? null }], {
      patch: { wakeAt: at },
    });
    this.o.onChange?.(ref, run);
    this.wake();
  }

  get(ref: RunRef): Promise<RunRecord | undefined> {
    return this.o.store.get(ref);
  }

  history(ref: RunRef): Promise<HistoryEvent[]> {
    return this.o.store.history(ref);
  }

  /** One pass over the due runs; returns how many did any work. */
  async tick(limit = 50): Promise<number> {
    const due = await this.o.store.due(this.clock.now(), limit);
    let worked = 0;
    for (const ref of due) {
      try {
        if (await this.step(ref)) worked++;
      } catch (e) {
        this.o.log?.("workflow step failed", { run: ref.id, error: (e as Error).message });
      }
    }
    return worked;
  }

  /** Ticks until nothing is due at the current time (tests; the 2 AM test skips the clock between). */
  async runUntilIdle(maxPasses = 500): Promise<void> {
    for (let i = 0; i < maxPasses; i++) if ((await this.tick()) === 0) return;
    throw new Error("the engine never went idle");
  }

  /** The worker's loop: ticks, then waits `intervalMs` or until `wake()`. Returns a stop function. */
  loop(intervalMs = 500): () => Promise<void> {
    let running = true;
    const done = (async () => {
      while (running) {
        let worked = 0;
        try {
          worked = await this.tick();
        } catch (e) {
          this.o.log?.("workflow tick failed", { error: (e as Error).message });
        }
        if (worked > 0 || !running) continue;
        await new Promise<void>((r) => {
          const t = setTimeout(r, intervalMs);
          this.wakeUp = () => {
            clearTimeout(t);
            r();
          };
        });
        this.wakeUp = undefined;
      }
    })();
    return async () => {
      running = false;
      this.wake();
      await done;
    };
  }

  /** Lets a waiting loop tick now (after a start or a signal in this process). */
  wake(): void {
    this.wakeUp?.();
  }

  /** Works on one run, with its lease, until it has nothing left to do now. */
  async step(ref: RunRef): Promise<boolean> {
    const { store } = this.o;
    if (!(await store.lease(ref, this.owner, this.leaseMs))) return false;
    let worked = false;
    try {
      for (let pass = 0; pass < 100; pass++) {
        const run = await store.get(ref);
        if (run?.status !== "running") return worked;
        const events = await store.history(ref);
        const now = this.clock.now();
        const pending = pendingOf(events);

        // A child the parent recorded but a crash kept from starting, or one that finished
        // without the parent hearing of it.
        if (pending.children.length && (await this.reconcileChildren(ref, pending.children))) {
          worked = true;
          continue;
        }

        const fired = pending.timers
          .filter((t) => t.fireAt <= now)
          .sort((a, b) => a.fireAt - b.fireAt || a.seq - b.seq);
        if (fired.length) {
          await store.append(
            ref,
            fired.map((t) => ({ type: "timer_fired", at: now, seq: t.seq })),
          );
          worked = true;
          continue;
        }

        if (run.processed === 0 || events.slice(run.processed).some((e) => TRIGGERS.has(e.type))) {
          await this.task(run, events);
          worked = true;
          continue;
        }

        const ready = pending.activities.filter((a) => a.readyAt <= now);
        if (ready.length) {
          await Promise.all(ready.map((a) => this.attempt(ref, a)));
          worked = true;
          continue;
        }

        const next = Math.min(
          ...pending.timers.map((t) => t.fireAt),
          ...pending.activities.map((a) => a.readyAt),
        );
        if (await store.settle(ref, events.length, Number.isFinite(next) ? next : undefined)) return worked;
      }
      return worked;
    } finally {
      await store.release(ref, this.owner);
      if (worked) this.o.onChange?.(ref, await store.get(ref));
    }
  }

  /** Replays the history and records the calls the workflow makes next. */
  private async task(run: RunRecord, events: HistoryEvent[]): Promise<void> {
    const { store } = this.o;
    const ref = { workspaceId: run.workspaceId, id: run.id };
    const fn = this.o.workflows[run.type];
    if (!fn) throw new Error(`no workflow type ${run.type}`);
    let result: Awaited<ReturnType<typeof replay>>;
    try {
      result = await replay(run.id, fn, events);
    } catch (e) {
      if (!(e instanceof NonDeterminismError)) throw e;
      // Like Temporal, a run whose code no longer matches its history stops until the code is fixed.
      this.o.log?.("workflow is stuck", { run: run.id, error: e.message });
      await store.append(ref, [], { patch: { status: "stuck", error: toFailure(e), wakeAt: null } });
      return;
    }
    const at = this.clock.now();
    const add: HistoryEvent[] = [];
    for (const c of result.commands) {
      if (c.kind === "activity")
        add.push({
          type: "activity_scheduled",
          at,
          seq: c.seq,
          name: c.name,
          input: c.input ?? null,
          key: c.opts.key ?? `${run.id}:${c.seq}`,
          opts: c.opts,
        });
      else if (c.kind === "timer") add.push({ type: "timer_started", at, seq: c.seq, fireAt: c.fireAt });
      else if (c.kind === "cancel_timer") add.push({ type: "timer_cancelled", at, seq: c.seq });
      else
        add.push({
          type: "child_started",
          at,
          seq: c.seq,
          childType: c.childType,
          childId: c.childId,
          input: c.input ?? null,
        });
    }
    const o = result.outcome;
    if (o)
      add.push(
        o.ok ? { type: "completed", at, result: o.result ?? null } : { type: "failed", at, error: o.error },
      );
    try {
      await store.append(ref, add, {
        expectedLength: events.length,
        patch: {
          processed: events.length + add.length,
          ...(o
            ? o.ok
              ? { status: "completed" as const, result: o.result ?? null, wakeAt: null }
              : { status: "failed" as const, error: o.error, wakeAt: null }
            : {}),
        },
      });
    } catch (e) {
      if (e instanceof StaleHistory) return; // A signal came in meanwhile: the next pass replays with it.
      throw e;
    }
    for (const c of result.commands)
      if (c.kind === "child")
        await store.create({
          workspaceId: run.workspaceId,
          id: c.childId,
          type: c.childType,
          input: c.input,
          parent: { id: run.id, seq: c.seq },
          at,
        });
    if (o && run.parent)
      await this.tellParent(run, o.ok ? { ok: true, result: o.result } : { ok: false, error: o.error });
  }

  private async tellParent(
    run: RunRecord,
    o: { ok: true; result: unknown } | { ok: false; error: Failure },
  ): Promise<void> {
    if (!run.parent) return;
    const parent = { workspaceId: run.workspaceId, id: run.parent.id };
    const at = this.clock.now();
    const ev: HistoryEvent = o.ok
      ? { type: "child_completed", at, seq: run.parent.seq, result: o.result ?? null }
      : { type: "child_failed", at, seq: run.parent.seq, error: o.error };
    const history = await this.o.store.history(parent);
    const told = history.some(
      (e) => (e.type === "child_completed" || e.type === "child_failed") && e.seq === run.parent?.seq,
    );
    if (!told) await this.o.store.append(parent, [ev], { patch: { wakeAt: at } });
    this.wake();
  }

  /** True if it changed anything. */
  private async reconcileChildren(
    ref: RunRef,
    children: Array<{ seq: number; childType: string; childId: string; input: unknown }>,
  ): Promise<boolean> {
    let changed = false;
    for (const c of children) {
      const childRef = { workspaceId: ref.workspaceId, id: c.childId };
      const child = await this.o.store.get(childRef);
      if (!child) {
        await this.o.store.create({
          ...childRef,
          type: c.childType,
          input: c.input,
          parent: { id: ref.id, seq: c.seq },
          at: this.clock.now(),
        });
        changed = true;
      } else if (child.status === "completed" || child.status === "failed") {
        await this.tellParent(
          child,
          child.status === "completed"
            ? { ok: true, result: child.result }
            : { ok: false, error: child.error ?? { name: "Error", message: "child failed" } },
        );
        changed = true;
      }
    }
    return changed;
  }

  /** One attempt of an activity: recorded before it starts, its outcome after. */
  private async attempt(ref: RunRef, a: PendingActivity): Promise<void> {
    const { store } = this.o;
    const attempt = a.attempts + 1;
    const started = this.clock.now();
    if (a.lost)
      this.o.log?.("retrying an attempt a stopped worker left", { run: ref.id, activity: a.name, attempt });
    await store.append(ref, [{ type: "activity_attempt", at: started, seq: a.seq, attempt }]);
    const fn = this.o.activities[a.name];
    const timeoutMs = a.opts.timeoutMs ?? DEFAULT_TIMEOUT;
    const ac = new AbortController();
    const renew = setInterval(
      () => store.lease(ref, this.owner, this.leaseMs).catch(() => {}),
      Math.max(50, this.leaseMs / 3),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ev: HistoryEvent;
    try {
      if (!fn) throw new NonRetryableError(`no activity named ${a.name}`);
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          ac.abort();
          reject(new Error(`${a.name} took longer than ${timeoutMs} ms`));
        }, timeoutMs);
      });
      const result = await Promise.race([
        fn(a.input, {
          runId: ref.id,
          workspaceId: ref.workspaceId,
          seq: a.seq,
          key: a.key,
          attempt,
          now: started,
          signal: ac.signal,
        }),
        timeout,
      ]);
      ev = { type: "activity_completed", at: this.clock.now(), seq: a.seq, result: result ?? null };
    } catch (e) {
      const error = toFailure(e);
      const max = a.opts.maxAttempts ?? DEFAULT_ATTEMPTS;
      const at = this.clock.now();
      ev =
        error.nonRetryable || attempt >= max
          ? { type: "activity_failed", at, seq: a.seq, error }
          : {
              type: "activity_retry",
              at,
              seq: a.seq,
              attempt,
              retryAt: at + (a.opts.backoffMs ?? DEFAULT_BACKOFF) * 2 ** (attempt - 1),
              error,
            };
    } finally {
      clearInterval(renew);
      if (timer) clearTimeout(timer);
    }
    await store.append(ref, [ev]);
  }
}
