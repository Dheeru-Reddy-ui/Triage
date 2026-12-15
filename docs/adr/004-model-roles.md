# ADR-004: Code names model roles, never models

- Status: accepted
- Date: 2026-12-15

## Context

Free open-weight models change every few weeks, and free endpoints appear and disappear. The decision
must not depend on which model happens to answer.

## Decision

- Roles: reviewer, verifier, reasoner, judge, cheap, local, plus the local injection screen, embedder
  and reranker. Each role maps to an ordered fallback chain in `roles.yaml`.
- The verifier and the judge come from labs other than the reviewer's, so their mistakes don't
  overlap. The loader rejects a config that breaks this.
- The merge rule (`packages/ai/merge.ts`): the rules decision is the floor. The AI can raise it, and a
  BLOCK the rules didn't raise only counts when the verifier agrees and every citation validates.
  Otherwise the result is WARN with "needs human".
- The P5 bake-off confirms or replaces each pick on TRiage's own eval set; a daily health watcher
  demotes models that time out, vanish or regress.

## Consequences

- Swapping a model is a config change. Every review records the model, the provider and the prompt
  hash, so results stay explainable after a swap.
