/**
 * TRiage's workflows on Temporal (ADR-023): the worker's `workflowsPath`. Temporal bundles this module
 * into its deterministic sandbox and registers each export as a workflow type, under the names
 * TRiage's engine uses. Export workflow functions only.
 */
import type { ReleaseInput, ReviewInput } from "../release/types";
import { type RollbackInput, releaseWorkflows } from "../release/workflow";
import { temporalContext } from "./context";
import type { Envelope } from "./shared";

export const release = (e: Envelope) => releaseWorkflows.release(temporalContext(e), e.input as ReleaseInput);
export const reviewChange = (e: Envelope) =>
  releaseWorkflows.reviewChange(temporalContext(e), e.input as ReviewInput);
export const rollback = (e: Envelope) =>
  releaseWorkflows.rollback(temporalContext(e), e.input as RollbackInput);

export const webhook = (e: Envelope) =>
  releaseWorkflows.webhook(temporalContext(e), e.input as { id: string });
