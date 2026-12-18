/**
 * What TRiage's workflows and activities receive on Temporal (ADR-023). Temporal's ids are global to a
 * namespace, so a run's id carries its workspace; the workspace and TRiage's run id ride along with
 * the input, as TRiage's engine hands them to activities.
 */

/** A workflow's argument on Temporal. */
export interface Envelope {
  workspaceId: string;
  /** TRiage's run id, e.g. `release:<uuid>`. */
  runId: string;
  input: unknown;
}

/** An activity's argument on Temporal. */
export interface ActivityEnvelope {
  workspaceId: string;
  runId: string;
  /** The call's number in its run. */
  seq: number;
  /** The idempotency key its effect is applied under. */
  key: string;
  input: unknown;
}

export const temporalId = (workspaceId: string, runId: string): string => `${workspaceId}/${runId}`;
