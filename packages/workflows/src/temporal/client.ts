/**
 * Starting and signalling TRiage's workflows on Temporal (ADR-023): the release service's
 * WorkflowClient when TRIAGE_WORKFLOWS=temporal. Runs go to one task queue; apps/worker polls it.
 */
import {
  Client,
  Connection,
  WorkflowExecutionAlreadyStartedError,
  WorkflowNotFoundError,
} from "@temporalio/client";
import { historyToJSON } from "@temporalio/common/lib/proto-utils";
import { RunClosed } from "../engine/engine";
import type { RunRef } from "../engine/store";
import { type Envelope, temporalId } from "./shared";

export interface TemporalWorkflows {
  start(ref: RunRef, type: string, input: unknown): Promise<boolean>;
  signal(ref: RunRef, name: string, payload: unknown): Promise<void>;
  history(ref: RunRef): Promise<unknown[]>;
}

export function temporalWorkflows(client: Client, taskQueue: string): TemporalWorkflows {
  const handle = (ref: RunRef) => client.workflow.getHandle(temporalId(ref.workspaceId, ref.id));
  return {
    async start(ref, type, input) {
      const args: [Envelope] = [{ workspaceId: ref.workspaceId, runId: ref.id, input }];
      try {
        await client.workflow.start(type, {
          taskQueue,
          workflowId: temporalId(ref.workspaceId, ref.id),
          args,
        });
        return true;
      } catch (e) {
        if (e instanceof WorkflowExecutionAlreadyStartedError) return false;
        throw e;
      }
    },
    async signal(ref, name, payload) {
      try {
        await handle(ref).signal(name, payload);
      } catch (e) {
        if (e instanceof WorkflowNotFoundError)
          throw new RunClosed(`run ${ref.id} isn't running on Temporal`);
        throw e;
      }
    },
    async history(ref) {
      const h = await handle(ref).fetchHistory();
      return (JSON.parse(historyToJSON(h)) as { events?: unknown[] }).events ?? [];
    },
  };
}

export async function connectTemporal(o: { address: string; namespace: string }): Promise<Client> {
  const connection = await Connection.connect({ address: o.address });
  return new Client({ connection, namespace: o.namespace });
}
