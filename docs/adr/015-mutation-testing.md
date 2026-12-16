# ADR-015: Mutation testing of the gate checks runs in place, sharing one test process

- Status: accepted
- Date: 2026-12-15

## Context

P1's done-when includes a mutation score of at least 85% for the gate checks (plan P1, metrics). The
checks are 1,431 mutants over `packages/core/src/checks`. Their tests are the core unit tests plus the
golden snapshot test in `packages/evals`, which runs every golden scenario through the engine: the
golden set is the best oracle the checks have.

StrykerJS normally copies the project into a sandbox per worker. In this pnpm workspace the sandbox
breaks the `workspace:` links between `@triage/evals` and `@triage/core`, so the golden test would run
against the unmutated core and every mutant it covers would look like it survived. The machine is a
16-core laptop with about 3 GB of free memory while the run goes on.

## Decision

- Stryker mutates `packages/core` **in place** (`inPlace: true`), so the workspace links resolve to the
  mutated sources. Stryker backs the files up first and restores them when it ends; nothing else may
  edit `packages/core/src` or `packages/core/test` during a run.
- The vitest runner uses `packages/core/vitest.stryker.config.ts`: the core tests plus the golden
  snapshot test, with `isolate: false`, so a worker loads abaplint once and reuses it.
  The 10,000-run property test is left out; it guards the planner, not the checks, and would dominate
  the run.
- `coverageAnalysis: "perTest"`, three concurrent workers, thresholds high 90, low 85, break 85.
  The run fails below 85%.
- Mutation testing runs on demand (`pnpm --filter @triage/core run mutation`) and weekly in CI
  (`mutation-weekly` workflow), not on every push: a full run takes about two hours on the laptop.

## Consequences

- A run blocks edits to core for its duration; other packages can change meanwhile.
- `isolate: false` means module state carries across test files: the abaplint issue cache in
  `abap/workspace.ts` is keyed by content and safe to share; tests must not depend on global state.
- Surviving mutants are read from `packages/core/reports/mutation/mutation.json` and either get a
  test or a written reason in the build log (equivalent mutants).
