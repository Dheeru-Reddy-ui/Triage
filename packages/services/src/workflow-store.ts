/**
 * The workflow engine's store on Postgres (ADR-023): runs and their append-only histories in the
 * workspace's own rows, under RLS. Only `due` looks across workspaces, through a SECURITY DEFINER
 * function that returns run ids and nothing else (migration 0003).
 */
import { type Db, rowsOf, schema, withWorkspace } from "@triage/db";
import {
  type HistoryEvent,
  type NewRun,
  type RunPatch,
  type RunRecord,
  type RunRef,
  StaleHistory,
  type WorkflowStore,
} from "@triage/workflows/engine";
import { and, asc, eq, sql } from "drizzle-orm";

const { workflowRuns: runs, workflowEvents: events } = schema;

const ms = (d: Date | null | undefined) => (d ? d.getTime() : undefined);

export class PgWorkflowStore implements WorkflowStore {
  constructor(private readonly db: Db) {}

  async create(r: NewRun): Promise<boolean> {
    return withWorkspace(this.db, r.workspaceId, async (tx) => {
      const made = await tx
        .insert(runs)
        .values({
          id: r.id,
          workspaceId: r.workspaceId,
          type: r.type,
          status: "running",
          parentId: r.parent?.id ?? null,
          parentSeq: r.parent?.seq ?? null,
          processed: 0,
          historyLength: 1,
          wakeAt: new Date(r.at),
          createdAt: new Date(r.at),
        })
        .onConflictDoNothing()
        .returning({ id: runs.id });
      if (made.length === 0) return false;
      const started: HistoryEvent = { type: "started", at: r.at, input: r.input ?? null };
      await tx.insert(events).values({
        workspaceId: r.workspaceId,
        runId: r.id,
        seq: 1,
        type: "started",
        at: new Date(r.at),
        event: started,
      });
      return true;
    });
  }

  async get(ref: RunRef): Promise<RunRecord | undefined> {
    const [row] = await withWorkspace(this.db, ref.workspaceId, (tx) =>
      tx.select().from(runs).where(eq(runs.id, ref.id)).limit(1),
    );
    if (!row) return undefined;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      type: row.type,
      status: row.status as RunRecord["status"],
      parent: row.parentId ? { id: row.parentId, seq: row.parentSeq ?? 0 } : undefined,
      processed: row.processed,
      wakeAt: ms(row.wakeAt),
      result: row.result ?? undefined,
      error: (row.error as RunRecord["error"]) ?? undefined,
      createdAt: row.createdAt.getTime(),
      updatedAt: row.updatedAt.getTime(),
    };
  }

  async history(ref: RunRef): Promise<HistoryEvent[]> {
    const rows = await withWorkspace(this.db, ref.workspaceId, (tx) =>
      tx
        .select({ event: events.event })
        .from(events)
        .where(eq(events.runId, ref.id))
        .orderBy(asc(events.seq)),
    );
    return rows.map((r) => r.event as HistoryEvent);
  }

  async append(
    ref: RunRef,
    add: HistoryEvent[],
    opts: { expectedLength?: number | undefined; patch?: RunPatch | undefined } = {},
  ): Promise<number> {
    return withWorkspace(this.db, ref.workspaceId, async (tx) => {
      const locked = rowsOf<{ history_length: number }>(
        await tx.execute(sql`SELECT history_length FROM workflow_runs WHERE id = ${ref.id} FOR UPDATE`),
      );
      const length = locked[0]?.history_length;
      if (length === undefined) throw new Error(`no run ${ref.id}`);
      if (opts.expectedLength !== undefined && length !== opts.expectedLength)
        throw new StaleHistory(`${ref.id}: expected ${opts.expectedLength} events, found ${length}`);
      if (add.length)
        await tx.insert(events).values(
          add.map((e, i) => ({
            workspaceId: ref.workspaceId,
            runId: ref.id,
            seq: length + i + 1,
            type: e.type,
            at: new Date(e.at),
            event: e,
          })),
        );
      const p = opts.patch ?? {};
      await tx
        .update(runs)
        .set({
          historyLength: length + add.length,
          updatedAt: sql`now()`,
          ...(p.status !== undefined ? { status: p.status } : {}),
          ...(p.processed !== undefined ? { processed: p.processed } : {}),
          ...(p.wakeAt !== undefined ? { wakeAt: p.wakeAt === null ? null : new Date(p.wakeAt) } : {}),
          ...(p.result !== undefined ? { result: p.result } : {}),
          ...(p.error !== undefined ? { error: p.error } : {}),
        })
        .where(eq(runs.id, ref.id));
      return length + add.length;
    });
  }

  async settle(ref: RunRef, length: number, wakeAt: number | undefined): Promise<boolean> {
    const done = await withWorkspace(this.db, ref.workspaceId, (tx) =>
      tx
        .update(runs)
        .set({ wakeAt: wakeAt === undefined ? null : new Date(wakeAt) })
        .where(and(eq(runs.id, ref.id), eq(runs.historyLength, length)))
        .returning({ id: runs.id }),
    );
    return done.length > 0;
  }

  async due(now: number, limit: number): Promise<RunRef[]> {
    const rows = rowsOf<{ id: string; workspace_id: string }>(
      await this.db.execute(
        sql`SELECT id, workspace_id FROM triage_due_workflows(${new Date(now).toISOString()}::timestamptz, ${limit})`,
      ),
    );
    return rows.map((r) => ({ id: r.id, workspaceId: r.workspace_id }));
  }

  async lease(ref: RunRef, owner: string, leaseMs: number): Promise<boolean> {
    const rows = await withWorkspace(this.db, ref.workspaceId, (tx) =>
      tx.execute(sql`
        UPDATE workflow_runs SET lease_owner = ${owner},
          lease_until = clock_timestamp() + ${leaseMs} * interval '1 millisecond'
        WHERE id = ${ref.id}
          AND (lease_until IS NULL OR lease_until < clock_timestamp() OR lease_owner = ${owner})
        RETURNING id`),
    );
    return rowsOf(rows).length > 0;
  }

  async release(ref: RunRef, owner: string): Promise<void> {
    await withWorkspace(this.db, ref.workspaceId, (tx) =>
      tx
        .update(runs)
        .set({ leaseOwner: null, leaseUntil: null })
        .where(and(eq(runs.id, ref.id), eq(runs.leaseOwner, owner))),
    );
  }
}
