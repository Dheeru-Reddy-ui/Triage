# ADR-014: Syntax checks beyond abaplint, and one syntax finding per object

- Status: accepted
- Date: 2026-12-15

## Context

`syntax_target` runs abaplint against the target's state. Two gaps showed up while labeling the golden
set from gate policy v1:

- abaplint checks the SELECT list against the table but not the columns in WHERE, ON, GROUP BY, HAVING,
  ORDER BY or SET. Removing a column used only in a WHERE clause (G-ABAP-202) passed, although the
  target's syntax check fails.
- abaplint accepts `METHODS m REDEFINITION` when no superclass has `m` and only fails later, at the
  METHOD implementation, followed by cascade errors. Removing a superclass method (G-ABAP-201) was
  reported at the wrong line, with noise after it.

## Decision

- `packages/core/src/abap/structure.ts` adds two structural checks: SQL columns against the table, and
  redefinitions against the superclass. Both run only against objects whose definition is fully
  known: an unknown table, a statement with a subquery or a dynamic source, or an SAP superclass never
  produces an error.
- A structural issue that abaplint reports on the same statement is dropped, so nothing is counted twice.
- Introduced syntax errors give one finding per object: the first error by line, with a count of the
  errors after it. Cascades stay visible as a count but don't become separate findings.

## Consequences

- Both cases are fixed in the engine and their labels did not change.
- The checks under-report by design. A missing column in a join is reported only when every source
  is known and none has it.
