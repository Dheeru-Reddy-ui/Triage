/**
 * A WorkflowContext made of Temporal's workflow APIs (ADR-023), so the release workflow runs on
 * Temporal unchanged. Inside Temporal's sandbox `Date.now()` is the workflow task's time, the same
 * on every replay, and signals sent before a handler exists are buffered until it is set: the same
 * guarantees TRiage's engine gives.
 */
import * as wf from "@temporalio/workflow";
import {
  ActivityFailure,
  type ActivityOptions,
  ChildFailure,
  type Failure,
  type WorkflowContext,
} from "../context";
import { type ActivityEnvelope, type Envelope, temporalId } from "./shared";

type Activity = (a: ActivityEnvelope) => Promise<unknown>;

/** The cause Temporal wraps an activity's or a child's failure around, as TRiage's history keeps it. */
function failureOf(e: unknown): Failure {
  const cause = (e as { cause?: unknown }).cause ?? e;
  if (cause instanceof wf.ApplicationFailure)
    return {
      name: cause.type ?? "Error",
      message: cause.message,
      nonRetryable: cause.nonRetryable || undefined,
    };
  if (cause instanceof Error) return { name: cause.name, message: cause.message };
  return { name: "Error", message: String(cause) };
}

export function temporalContext(env: Envelope): WorkflowContext {
  let seq = 0;
  return {
    runId: env.runId,
    now: () => Date.now(),
    async activity<O>(name: string, input: unknown, opts?: ActivityOptions): Promise<O> {
      seq++;
      const acts = wf.proxyActivities<Record<string, Activity>>({
        startToCloseTimeout: opts?.timeoutMs ?? 60_000,
        retry: {
          maximumAttempts: opts?.maxAttempts ?? 3,
          initialInterval: opts?.backoffMs ?? 1_000,
          backoffCoefficient: 2,
        },
      });
      const call = acts[name] as Activity;
      try {
        return (await call({
          workspaceId: env.workspaceId,
          runId: env.runId,
          seq,
          key: opts?.key ?? `${env.runId}:${seq}`,
          input,
        })) as O;
      } catch (e) {
        if (e instanceof wf.ActivityFailure) throw new ActivityFailure(name, failureOf(e));
        throw e;
      }
    },
    async sleepUntil(at: number): Promise<void> {
      const ms = at - Date.now();
      if (ms > 0) await wf.sleep(ms);
    },
    async waitUntil(ready: () => boolean, until?: number): Promise<boolean> {
      if (until === undefined) {
        await wf.condition(ready);
        return true;
      }
      const ms = until - Date.now();
      if (ms <= 0) return ready();
      return wf.condition(ready, ms);
    },
    onSignal<P>(name: string, handler: (payload: P) => void): void {
      wf.setHandler(wf.defineSignal<[P]>(name), (payload: P) => handler(payload));
    },
    async child<O>(type: string, id: string, input: unknown): Promise<O> {
      const args: [Envelope] = [{ workspaceId: env.workspaceId, runId: id, input }];
      try {
        return (await wf.executeChild(type, { workflowId: temporalId(env.workspaceId, id), args })) as O;
      } catch (e) {
        if (e instanceof wf.ChildWorkflowFailure) throw new ChildFailure(id, failureOf(e));
        throw e;
      }
    },
    uuid: () => wf.uuid4(),
  };
}
