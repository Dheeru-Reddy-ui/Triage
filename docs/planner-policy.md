# Planner and simulator policy v1

Status: written on 15 Dec 2026, before the planner code and before any `G-PLAN` case was labeled.
Planner golden cases are labeled from this file. Changing it needs a new version and an ADR.

The gate answers "is this change safe in the target as it is now". The planner answers "in what order
can these transports go into the target, and what else has to come with them". The simulator answers
"what happens, system by system, if we import them in that order".

## Planner

**Input.** A target system and either a change, a bundle of transports, or nothing (then the target's
import queue: released transports not yet imported, in export order). A bundle that doesn't contain the
change gets it added. Transports already imported into the target are dropped and listed.

**Edges.** `A → B` means A must be imported before B.

1. **Dependency.** An object B carries references something (an object or a component of one) that
   does not resolve in the target after importing B alone. The target's current version of the object
   may already have the same unresolved reference; then the reference is not B's problem and adds no
   edge. Otherwise the providers are the transports not yet imported into the target that would make
   it resolve. The planner picks, in this order:
   - a provider already in the bundle;
   - else the earliest-exported _released_ provider, which is **added** to the bundle. Its own
     dependencies are resolved the same way. The result is the **smallest safe bundle**: the change
     plus every not-yet-imported transport it transitively needs, and nothing else;
   - else, if only a modifiable transport ships it, a blocker `unreleased_dependency`;
   - else a blocker `missing_dependency`.

   With completion turned off, a provider outside the bundle is a blocker `outside_bundle`.
2. **Version.** Two bundle transports carry the same object: the one with the lower version goes
   first. A deletion is ordered against the others by export time.

**Downgrade.** A bundle transport carries a version lower than the one active in the target: blocker
`downgrade`. No order fixes that; the transport should not be imported.

**Cycles.** Transports that depend on each other (a strongly connected component of the graph) form
one import step. They have to be imported in the same run.

**Order.** A topological order of the steps. Ties go to export order (`exportedAt`, then declaration
order), so the result doesn't depend on how the bundle is listed and matches the order `tp` would use
when nothing forces another one. Inside a step, versions go up: tp imports a run in order and the last
transport carrying an object wins, so version edges order the step's members, then export order.

**Moved.** A transport is moved when an edge puts it before one it came after in the proposed order
(the bundle as listed, else the queue). Reordering by tie-break alone is not a move, and neither is
an edge inside a cycle: its transports are imported in one run, so none goes before another.

**Decision.**

| Decision | When                                                                     |
| -------- | ------------------------------------------------------------------------ |
| BLOCK    | Any blocker.                                                             |
| WARN     | No blocker, and a cycle, an added transport or a moved transport exists. |
| PASS     | Otherwise: the bundle can go in as proposed.                             |

## Simulator

**Route.** By default every `QAS` system, then every `PRD` system, in landscape order. A transport
already imported into a system is skipped there.

**Import runs.** The simulator takes the planner's steps (or a plain order, one run per transport).
A run with several transports, a cycle, imports them together as tp does in one import: each member
is reviewed against the system with the run's other members already in it, and all are applied at
once, in run order. The objects a member carries are reviewed against what the members before it leave
(a later member's version of the same object only replaces it afterwards). A member that would end
with RC 12 is not imported; the others are.

**Each import** is reviewed by the gate (policy v1) against the system _as the simulation has left it_,
with its pipeline being itself followed by the rest of the order. The predicted return code follows the
gate's RC model:

| RC  | Meaning                | When                                                                                                                             |
| --- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 12  | Import cannot run      | `incomplete_tasks` or `component_level` BLOCK. Nothing is imported.                                                              |
| 8   | Imported with errors   | BLOCK in `syntax_target`, `missing_dependency`, `ddic_consistency` or `deleted_referenced`. Objects are imported but broken.     |
| 4   | Imported with warnings | Any non-INFO finding in `ddic_consistency`, `component_level`, `critical_object`, `sequence`, `downgrade`, `deleted_referenced`. |
| 0   | Clean                  | Otherwise.                                                                                                                       |

**Restore points.** Before each import that runs, the simulator records what it overwrites: for every
object, the active version before (or that it did not exist) and after; for every customizing key,
the values before. Rolling back to a restore point re-imports those versions.

**What-if.** A simulation can be rerun with transports skipped, a different order, or different
component levels for a system (an upgrade). The result lists, per system and transport, the return
codes that change.

## Blast radius

Starting from the changed objects, the where-used graph is followed backwards (who uses this?) up to six
levels, through classes, interfaces, function modules, includes, DDIC objects and CDS entities. It
stops at entry points: executable programs, transactions, service bindings (Fiori apps and APIs) and
iFlows. Usage counts per transaction are synthetic until real ST03N/SUSG data exists: a seeded number
per system and transaction, marked as synthetic wherever it is shown.
