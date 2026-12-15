# ADR-013: Planner and simulator policy v1

- Status: accepted
- Date: 2026-12-15

## Context

M2 (planner and simulator) decides import order, which transports a change needs, and what each import
will return. Those answers have to agree with the gate: a plan the gate would block in the first system
is worse than no plan. The plan names graphology, an order that respects every edge, determinism and a
smallest safe bundle, but not the rules behind them.

## Decision

- `docs/planner-policy.md` is the policy, written before the planner code and before any `G-PLAN` case
  was labeled. Planner golden cases are labeled from it.
- One where-used graph (`packages/core/src/graph/where-used.ts`) serves the gate, the planner and the
  blast radius. A dependency edge exists only when a reference fails to resolve in the target, so the
  planner and the gate's `missing_dependency` check read the same facts.
- The smallest safe bundle grows from the change through released providers only, earliest export
  first, and prefers a provider already in the bundle. A modifiable or missing provider is a blocker,
  not a guess.
- Cycles become one import step, ordered inside by version, because `tp` imports a run in order and
  the last carrier of an object wins.
- The simulator does not predict return codes itself: it runs the gate on every import against the
  state the simulation has reached, so its RC model is the gate's.

## Consequences

- Ties go to export order, so a plan doesn't depend on how the bundle is listed. Property tests check
  this, the edge order, the bundle contents and the decision on 10,000 generated landscapes against an
  oracle that doesn't use the planner's graph code. A second property checks that every unblocked plan
  imports with RC 0 everywhere, on 300 landscapes.
- Two refinements came from the property tests before the policy was first committed, and no
  `G-PLAN` label changed: the order inside a cycle (versions go up), and how the simulator reviews a
  member of a multi-transport run (against what the members before it leave). The simulator also places
  each import at the head of its own pipeline; the gate's default placement by export time had made a
  later, newer transport look as if it was imported first.
- Two objects whose versions cross between the same two transports in one cycle can't be ordered; the
  planner keeps export order there. It is rare and not flagged yet.
