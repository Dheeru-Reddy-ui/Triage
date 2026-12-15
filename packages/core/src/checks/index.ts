import { codeRules } from "./code-rules";
import { customizingConflict } from "./customizing";
import { ddicConsistency } from "./ddic";
import { deletedReferenced } from "./deleted";
import { missingDependency } from "./dependency";
import {
  componentLevel,
  criticalObject,
  incompleteTasks,
  templateProtection,
  ticketPolicy,
} from "./governance";
import { downgrade, parallelCollision, sequence } from "./sequence";
import { syntaxTarget } from "./syntax";
import type { CheckDef } from "./types";

/** The 14 gate checks in policy order. parallel_collision reads sequence and downgrade results. */
export const CHECKS: readonly CheckDef[] = [
  { id: "missing_dependency", run: missingDependency },
  { id: "sequence", run: sequence },
  { id: "downgrade", run: downgrade },
  { id: "syntax_target", run: syntaxTarget },
  { id: "ddic_consistency", run: ddicConsistency },
  { id: "component_level", run: componentLevel },
  { id: "critical_object", run: criticalObject },
  { id: "code_rules", run: codeRules },
  { id: "ticket_policy", run: ticketPolicy },
  { id: "parallel_collision", run: parallelCollision },
  { id: "customizing_conflict", run: customizingConflict },
  { id: "incomplete_tasks", run: incompleteTasks },
  { id: "deleted_referenced", run: deletedReferenced },
  { id: "template_protection", run: templateProtection },
];

export type { Check, CheckDef } from "./types";
