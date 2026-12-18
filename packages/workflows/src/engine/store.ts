import type { Failure } from "../context";
import type { HistoryEvent } from "./history";

export type RunStatus = "running" | "completed" | "failed" | "stuck";

/** A run is addressed within its workspace: the Postgres store reads it under that workspace's RLS. */
export interface RunRef {
  workspaceId: string;
  id: string;
}

export interface RunRecord extends RunRef {
  type: string;
  status: RunStatus;
  parent?: { id: string; seq: number } | undefined;
  /** History length the last workflow task was based on. */
  processed: number;
  /** When the run next needs a worker; undefined while it only waits for a signal or a child. */
  wakeAt?: number | undefined;
  result?: unknown;
  error?: Failure | undefined;
  createdAt: number;
  updatedAt: number;
}

export interface NewRun extends RunRef {
  type: string;
  input: unknown;
  parent?: { id: string; seq: number } | undefined;
  at: number;
}

export interface RunPatch {
  status?: RunStatus | undefined;
  processed?: number | undefined;
  wakeAt?: number | null | undefined;
  result?: unknown;
  error?: Failure | undefined;
}

/** The history changed after the reader looked: what it meant to append rests on a stale view. */
export class StaleHistory extends Error {
  override name = "StaleHistory";
}

/**
 * Where runs and their histories live. `append` is atomic: the events and the patch land together or
 * not at all, and with `expectedLength` only if nobody appended in between.
 */
export interface WorkflowStore {
  /** Creates the run with its `started` event; false if a run with this id exists already. */
  create(run: NewRun): Promise<boolean>;
  get(ref: RunRef): Promise<RunRecord | undefined>;
  history(ref: RunRef): Promise<HistoryEvent[]>;
  /** Appends events (and applies `patch`); returns the new history length. */
  append(
    ref: RunRef,
    events: HistoryEvent[],
    opts?: { expectedLength?: number | undefined; patch?: RunPatch | undefined },
  ): Promise<number>;
  /** Sets when the run next needs a worker, unless its history grew past `length` meanwhile. */
  settle(ref: RunRef, length: number, wakeAt: number | undefined): Promise<boolean>;
  /** Running runs due at `now` (engine time) whose lease is free. */
  due(now: number, limit: number): Promise<RunRef[]>;
  /** Takes or extends the run's lease for `ms` of wall-clock time; false if another worker holds it. */
  lease(ref: RunRef, owner: string, ms: number): Promise<boolean>;
  release(ref: RunRef, owner: string): Promise<void>;
}

const copy = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** In memory, for tests. Values go through JSON on the way in, as they would into Postgres. */
export class MemoryStore implements WorkflowStore {
  private runs = new Map<string, { run: RunRecord; events: HistoryEvent[]; owner?: string; until: number }>();

  async create(r: NewRun): Promise<boolean> {
    if (this.runs.has(r.id)) return false;
    this.runs.set(r.id, {
      run: {
        id: r.id,
        workspaceId: r.workspaceId,
        type: r.type,
        status: "running",
        parent: r.parent,
        processed: 0,
        wakeAt: r.at,
        createdAt: r.at,
        updatedAt: r.at,
      },
      events: [copy({ type: "started", at: r.at, input: r.input ?? null })],
      until: 0,
    });
    return true;
  }

  async get(ref: RunRef): Promise<RunRecord | undefined> {
    const e = this.entry(ref);
    return e ? copy(e.run) : undefined;
  }

  async history(ref: RunRef): Promise<HistoryEvent[]> {
    return copy(this.entry(ref)?.events ?? []);
  }

  async append(
    ref: RunRef,
    events: HistoryEvent[],
    opts: { expectedLength?: number | undefined; patch?: RunPatch | undefined } = {},
  ): Promise<number> {
    const e = this.entry(ref);
    if (!e) throw new Error(`no run ${ref.id}`);
    if (opts.expectedLength !== undefined && e.events.length !== opts.expectedLength)
      throw new StaleHistory(`${ref.id}: expected ${opts.expectedLength} events, found ${e.events.length}`);
    e.events.push(...events.map(copy));
    if (opts.patch) this.patch(e.run, opts.patch);
    return e.events.length;
  }

  async settle(ref: RunRef, length: number, wakeAt: number | undefined): Promise<boolean> {
    const e = this.entry(ref);
    if (!e || e.events.length !== length) return false;
    e.run.wakeAt = wakeAt;
    return true;
  }

  async due(now: number, limit: number): Promise<RunRef[]> {
    const t = Date.now();
    return [...this.runs.values()]
      .filter(
        (e) => e.run.status === "running" && e.run.wakeAt !== undefined && e.run.wakeAt <= now && e.until < t,
      )
      .sort((a, b) => (a.run.wakeAt ?? 0) - (b.run.wakeAt ?? 0))
      .slice(0, limit)
      .map((e) => ({ workspaceId: e.run.workspaceId, id: e.run.id }));
  }

  async lease(ref: RunRef, owner: string, ms: number): Promise<boolean> {
    const e = this.entry(ref);
    if (!e) return false;
    const t = Date.now();
    if (e.until >= t && e.owner !== owner) return false;
    e.owner = owner;
    e.until = t + ms;
    return true;
  }

  async release(ref: RunRef, owner: string): Promise<void> {
    const e = this.entry(ref);
    if (e && e.owner === owner) e.until = 0;
  }

  private entry(ref: RunRef) {
    const e = this.runs.get(ref.id);
    return e && e.run.workspaceId === ref.workspaceId ? e : undefined;
  }

  private patch(run: RunRecord, p: RunPatch) {
    if (p.status !== undefined) run.status = p.status;
    if (p.processed !== undefined) run.processed = p.processed;
    if (p.wakeAt !== undefined) run.wakeAt = p.wakeAt ?? undefined;
    if (p.result !== undefined) run.result = copy(p.result);
    if (p.error !== undefined) run.error = copy(p.error);
  }
}
