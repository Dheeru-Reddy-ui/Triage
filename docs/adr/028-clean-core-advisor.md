# ADR-028: Clean core advises and the release policy enforces; fixes are shown only when abaplint finds nothing new

- Status: accepted
- Date: 2026-12-19

## Context

Plan P10 asks for a level A to D for every SAP object a custom object uses, from SAP's
Cloudification Repository, rolled up per transport and package with a trend over time; successor
APIs; AI fix patches shown only if they pass abaplint with no new findings; a SARIF export; and a
policy hook, "no Level D in transports headed for PRD". In ATC's terms, released APIs are Level A,
classic APIs B, internal objects C and objects not to use D.

The gate (P1) decides with 14 checks, and set G holds it at 170 of 170. A use of an internal SAP
object is not a defect that breaks a transport: most existing custom code is Level C, and blocking it
would block almost every release.

## Decision

**A use gets its level from the repository entry it resolves to.** `entryLevel`
(`packages/core/src/cleancore/levels.ts`): released is A; classicAPI is B; deprecated is B with a
successor and C without one; notToBeReleased is C; noAPI is D. An SAP object the repository doesn't
list is C ("not classified"): it isn't released, and it isn't known to be safe. Two rules override the
entry: a write to an SAP table is D, and in an object marked ABAP for Cloud Development (abapGit's
`ABAP_LANGU_VERSION` 5) every use below A is D. Where the repository lists an object in both its
files, the release info wins over the classic-API classifications (`indexCatalog`). An object's level
is the worst of its uses; one that uses no SAP object has none.

**Uses come from the parsed code, not from text.** `extractFacts` (abaplint's statements) names
types, tables, function modules, classes and interfaces. Customer names, local types, the language's
own types and keywords are left out. A write counts when its target is a database table: `MODIFY
itab FROM wa` on a declared internal table is not one, even where abaplint parses it as a database
statement.

**Clean core advises; the release policy enforces.** The level is not a 15th gate check, and the
gate's decisions don't change. The Rego pack gets a `clean_core` control
(`packages/policies/rego/triage/controls/clean_core.rego`). It denies a release to production that
ships an object at the first refused level (`config.clean_core.level`, D by default) or worse. By
default only the uses the change adds count (`scope: "introduced"`), so legacy code doesn't stop every
fix to it; `scope: "object"` counts the object's whole level. Like every control it can deny, warn or
be off, per workspace.

**A fix is shown only when abaplint finds nothing new.** A patch comes from rules first: an ABAP SQL
read of one SAP table whose successor CDS view has a known field mapping (BSEG, KNA1, MARA, T001,
VBAK) is rewritten to the view, each column aliased to its old name so the code reading the result
doesn't change. The rule declines `SELECT *`, joins, subqueries, the old syntax and unmapped columns.
Otherwise a model proposes the patch. Either way `checkPatch` compares abaplint's findings on the
target with the object as it ships and with the patch applied, over every object the patch can
affect, and the screen shows the patch only when nothing is new; otherwise it says "No fix shown" and
why.

**The trend grades history once, without the parse caches.** Each month of a system's history counts
the objects it held at the month's end, by level. Grading every version (15,576 for K4P) ran the API
out of memory: the parse caches filled with one-off old versions. The history pass now runs under
`uncached()` and yields every 25 ms. It takes about 5 minutes for K4P once per API start, peaking at
3.0 GB.

## Consequences

- Set G's decisions stay as they were. Clean core is evaluated on its own (`pnpm evals:cleancore`):
  operator 12 of plan E.2, G's clean-core labels, level probes and rule patches
  ([evals](../evals.md)).
- Production releases that introduce Level D are denied by default. A workspace that wants stricter
  or looser rules changes the control's configuration.
- Model patches need a provider key. Without one, only the rule path fixes, and the panel says
  when it has no fix.
- The levels move when SAP's repository moves: the catalog records its commit, and a new commit
  changes the levels of the objects whose state changed.
