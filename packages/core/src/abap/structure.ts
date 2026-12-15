import type { Members } from "./members";
import { parseAbap, type Stmt } from "./parse";

/**
 * Syntax errors abaplint does not report but the target's syntax check does. abaplint checks the
 * select list against the table, not the columns in WHERE, ON, GROUP BY, HAVING, ORDER BY or SET;
 * and it accepts `METHODS m REDEFINITION` when no superclass has `m`, failing only later at the
 * implementation. Both are checked here, only against objects whose definition is fully known, so
 * an unknown table or an SAP superclass never produces an error.
 */

export type StructuralRule = "sql_column" | "redefinition";

export interface StructuralIssue {
  row: number;
  /** First and last row of the statement, to line the issue up with abaplint's. */
  rows: [number, number];
  rule: StructuralRule;
  message: string;
  /** What is wrong, independent of where it is written: TABLE~COLUMN or CLASS~METHOD. */
  subject: string;
  /** The name a matching abaplint message would mention, lower-cased. */
  name: string;
  /** Normalized statement code, for fingerprints. */
  code: string;
}

export interface StructureLookup {
  /** Columns of a customer table in the state under review; undefined when it is not one. */
  table(name: string): Members | undefined;
  /** Components of a class including inherited ones; undefined when the class is unknown. */
  classMembers(name: string): Members | undefined;
}

function firstNameAfter(s: Stmt, keyword: string): { upper: string; row: number } | undefined {
  const T = s.tokens;
  const at = T.findIndex((t) => t.upper === keyword);
  for (let i = at + 1; at >= 0 && i < T.length; i++) {
    const t = T[i];
    if (t?.kind === "id") return { upper: t.upper, row: t.row };
  }
  return undefined;
}

export function structuralIssues(source: string, look: StructureLookup): StructuralIssue[] {
  const out: StructuralIssue[] = [];
  let cls: { name: string; superClass?: string | undefined } | undefined;
  for (const s of parseAbap(source).stmts) {
    const T = s.tokens;
    if (s.kind === "ClassDefinition") {
      const inh = T.findIndex((t, i) => t.upper === "INHERITING" && T[i + 1]?.upper === "FROM");
      cls = { name: T[1]?.upper ?? "", superClass: inh >= 0 ? T[inh + 2]?.upper : undefined };
    } else if (s.kind === "EndClass" || s.kind === "ClassImplementation") {
      cls = undefined;
    } else if (s.kind === "MethodDef" && cls?.superClass && T.some((t) => t.upper === "REDEFINITION")) {
      const method = firstNameAfter(s, T[0]?.upper === "CLASS-METHODS" ? "CLASS-METHODS" : "METHODS");
      // Interface methods (intf~meth) come from the interface, not from a superclass list.
      if (method && !method.upper.includes("~")) {
        const sup = look.classMembers(cls.superClass);
        if (sup && !sup.open && !sup.names.has(method.upper)) {
          out.push({
            row: method.row,
            rows: [s.row, s.endRow],
            rule: "redefinition",
            message: `Method "${method.upper}" is redefined, but no superclass of ${cls.name} defines it (superclass ${cls.superClass})`,
            subject: `${cls.name}~${method.upper}`,
            name: method.upper.toLowerCase(),
            code: s.code,
          });
        }
      }
    }

    const sql = s.sql;
    if (!sql || sql.tables.length === 0) continue;
    const byQualifier = new Map<string, string>();
    for (const t of sql.tables) {
      byQualifier.set(t.name, t.name);
      if (t.alias) byQualifier.set(t.alias, t.name);
    }
    for (const c of [...sql.selected, ...sql.columns]) {
      let table: string | undefined;
      let members: Members | undefined;
      if (c.qualifier) {
        table = byQualifier.get(c.qualifier);
        members = table ? look.table(table) : undefined;
      } else {
        // With a subquery or a dynamic source, a plain column may belong to a table not listed here.
        if (sql.complex || sql.aliases.has(c.name)) continue;
        if (sql.tables.length === 1) {
          table = sql.tables[0]?.name;
          members = table ? look.table(table) : undefined;
        } else {
          // In a join, a plain column is an error only when every source is known and none has it.
          const all = sql.tables.map((t) => look.table(t.name));
          if (all.some((m) => !m || m.open) || all.some((m) => m?.names.has(c.name))) continue;
          table = sql.tables.map((t) => t.name).join(", ");
          members = { names: new Set(), open: false };
        }
      }
      if (!table || !members || members.open || members.names.has(c.name)) continue;
      out.push({
        row: c.row,
        rows: [s.row, s.endRow],
        rule: "sql_column",
        message: `Column "${c.name}" is not in ${table}`,
        subject: `${table}~${c.name}`,
        name: c.name.toLowerCase(),
        code: s.code,
      });
    }
  }
  return out;
}
