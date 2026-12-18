/**
 * The Temporal side of apps/worker (ADR-023): TRiage's activities as Temporal activities, and a
 * worker that polls the task queue with the workflows of `@triage/workflows/temporal`.
 */
import { createRequire } from "node:module";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { NativeConnection, Worker } from "@temporalio/worker";
import { NonRetryableError } from "@triage/workflows";
import type { ActivityFn } from "@triage/workflows/engine";
import type { ActivityEnvelope } from "@triage/workflows/temporal/shared";

export type TemporalActivity = (a: ActivityEnvelope) => Promise<unknown>;

/** The module Temporal bundles into its sandbox: the workflows, nothing with I/O. */
export const workflowsPath = createRequire(import.meta.url).resolve("@triage/workflows/temporal");

/**
 * Each activity takes the envelope the workflow side sends and runs TRiage's activity with the same
 * information TRiage's engine gives it. A NonRetryableError becomes a non-retryable failure, so
 * Temporal stops retrying as TRiage's engine does.
 */
export function temporalActivities(fns: Record<string, ActivityFn>): Record<string, TemporalActivity> {
  const out: Record<string, TemporalActivity> = {};
  for (const [name, fn] of Object.entries(fns))
    out[name] = async (a) => {
      const c = Context.current();
      try {
        return await fn(a.input, {
          runId: a.runId,
          workspaceId: a.workspaceId,
          seq: a.seq,
          key: a.key,
          attempt: c.info.attempt,
          now: Date.now(),
          signal: c.cancellationSignal,
        });
      } catch (e) {
        if (e instanceof NonRetryableError) throw ApplicationFailure.nonRetryable(e.message, e.name);
        throw e;
      }
    };
  return out;
}

/** Starts a worker on the task queue; returns a function that drains and stops it. */
export async function runTemporalWorker(o: {
  address: string;
  namespace: string;
  taskQueue: string;
  activities: Record<string, ActivityFn>;
}): Promise<() => Promise<void>> {
  const connection = await NativeConnection.connect({ address: o.address });
  const worker = await Worker.create({
    connection,
    namespace: o.namespace,
    taskQueue: o.taskQueue,
    workflowsPath,
    activities: temporalActivities(o.activities),
  });
  const running = worker.run();
  return async () => {
    worker.shutdown();
    await running;
    await connection.close();
  };
}
