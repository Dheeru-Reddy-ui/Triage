import type { FuncParam } from "../model/types";
import { parseAbap, parseCaching, type Stmt, type Tok } from "./parse";

/**
 * Extracts the global names an ABAP source refers to, with the line of each use. Used for missing
 * dependencies, where-used (deleted objects, DDIC field users, blast radius) and planner edges.
 * It is deliberately syntactic: abaplint's full syntax check complements it for the cases it can
 * type-resolve.
 */

export type RefKind =
  | "class"
  | "intf"
  | "classOrIntf"
  | "type"
  | "table"
  | "function"
  | "program"
  | "include"
  | "transaction"
  | "msgclass"
  | "service"
  | "binding";

export interface AbapRef {
  kind: RefKind;
  name: string;
  member?: string | undefined;
  memberKind?: "method" | "attribute" | "type" | "field" | "param" | undefined;
  /** For function module parameters: the side of the parameter in the function module. */
  paramSide?: FuncParam["kind"] | undefined;
  line: number;
  /** CALL FUNCTION ... DESTINATION: the module may live in another system. */
  remote?: boolean | undefined;
  /** A database table this statement writes: INSERT, UPDATE, MODIFY or DELETE. */
  write?: true | undefined;
}

export interface SourceFacts {
  refs: AbapRef[];
  /** Types, classes and interfaces defined in this source. */
  localNames: Set<string>;
  /** Fields used in database statements, per table. */
  /** Tables a DB statement uses, the identifiers in it, and where each named column is written. */
  dbFieldUses: Array<{
    table: string;
    fields: Set<string>;
    line: number;
    rows?: Map<string, number> | undefined;
  }>;
  /** Structure component accesses resolved to a DDIC type: ls-field where ls TYPE ztab. */
  structFieldUses: Array<{ type: string; field: string; line: number }>;
}

const SKIP_TYPES = new Set([
  "#",
  "ANY",
  "DATA",
  "TABLE",
  "STANDARD",
  "SORTED",
  "HASHED",
  "INDEX",
  "LINE",
  "RANGE",
  "REF",
]);
const DB_KINDS = new Set([
  "Select",
  "SelectLoop",
  "UpdateDatabase",
  "ModifyDatabase",
  "InsertDatabase",
  "DeleteDatabase",
  "OpenCursor",
]);
const WRITE_KINDS = new Set(["UpdateDatabase", "ModifyDatabase", "InsertDatabase", "DeleteDatabase"]);
const SECTION_SIDE: Record<string, FuncParam["kind"]> = {
  EXPORTING: "importing",
  IMPORTING: "exporting",
  CHANGING: "changing",
  TABLES: "tables",
  EXCEPTIONS: "raising",
};

const unquote = (s: string) => s.replace(/^['`]|['`]$/g, "").toUpperCase();
const isId = (t: Tok | undefined): t is Tok => t?.kind === "id";

/** Type name after TYPE / TYPE REF TO / TYPE ... TABLE OF / TYPE RANGE OF / TYPE LINE OF, starting at index i (the TYPE token). */
function typeAfter(
  T: Tok[],
  i: number,
): { name: string; ref: boolean; table: boolean; at: number } | undefined {
  let j = i + 1;
  let ref = false;
  let table = false;
  while (j < T.length) {
    const u = T[j]?.upper;
    if (u === "REF" && T[j + 1]?.upper === "TO") {
      ref = true;
      j += 2;
      continue;
    }
    if (u === "STANDARD" || u === "SORTED" || u === "HASHED" || u === "ANY" || u === "INDEX") {
      j++;
      continue;
    }
    if ((u === "TABLE" || u === "RANGE" || u === "LINE") && T[j + 1]?.upper === "OF") {
      table = u === "TABLE" || u === "RANGE";
      j += 2;
      continue;
    }
    break;
  }
  const t = T[j];
  if (!isId(t) || SKIP_TYPES.has(t.upper)) return undefined;
  return { name: t.upper, ref, table, at: j };
}

/** The variable a target position declares or names: DATA(x), FIELD-SYMBOL(<x>), @x, x. */
function declTarget(T: readonly Tok[], from: number): string | undefined {
  const SKIP = new Set([
    "DATA",
    "FINAL",
    "FIELD-SYMBOL",
    "FIELD",
    "SYMBOL",
    "TABLE",
    "CORRESPONDING",
    "FIELDS",
    "OF",
    "@",
    "(",
    "-",
  ]);
  for (let i = from; i < Math.min(T.length, from + 8); i++) {
    const t = T[i] as Tok;
    if (SKIP.has(t.upper) || t.kind === "(" || t.kind === "-" || t.str === "@") continue;
    if (t.kind === "id" || t.kind === "other") return t.upper.replace(/^@/, "");
    return undefined;
  }
  return undefined;
}

const cache = new Map<string, SourceFacts>();

export function extractFacts(source: string): SourceFacts {
  const hit = cache.get(source);
  if (hit) return hit;
  const { stmts } = parseAbap(source);
  const localNames = new Set<string>();
  const varType = new Map<string, string>();
  const varRef = new Map<string, string>();
  const varRow = new Map<string, string>();
  const workAreas = new Set<string>();
  // Data objects the source declares (DATA x TYPE/LIKE, parameters, inline DATA(x)), with the type
  // name they're declared with where there is one.
  const declared = new Map<string, string | undefined>();

  // Pass 1: local definitions and variable typing.
  for (const s of stmts) {
    const T = s.tokens;
    const k = s.kind;
    const first = T[0]?.upper;
    if (k === "ClassDefinition" || k === "ClassDeferred" || k === "ClassDefinitionLoad") {
      if (isId(T[1])) localNames.add(T[1].upper);
    } else if (k === "Interface" || k === "InterfaceDeferred") {
      if (isId(T[1])) localNames.add(T[1].upper);
    } else if (k === "Tables" && isId(T[1])) {
      workAreas.add(T[1].upper);
    } else if (first === "TYPES") {
      const nameTok = T[1]?.upper === "BEGIN" || T[1]?.upper === "END" ? T[3] : T[1];
      if (nameTok && isId(nameTok)) localNames.add(nameTok.upper);
    }
    for (let i = 0; i < T.length; i++) {
      if (T[i]?.upper !== "TYPE") continue;
      const prev = T[i - 1];
      if (!prev) continue;
      // DATA lv TYPE x / VALUE(rv) TYPE x / iv_x TYPE x / <fs> TYPE x
      let varName: string | undefined;
      if (prev.kind === ")" && isId(T[i - 2]) && (T[i - 3]?.kind === "(" || T[i - 3]?.str === "("))
        varName = T[i - 2]?.upper;
      else if (prev.kind === "id" || prev.kind === "other") varName = prev.upper;
      const ta = typeAfter(T, i);
      if (varName && !declared.has(varName)) declared.set(varName, ta?.name);
      if (!varName || !ta) continue;
      if (ta.ref) varRef.set(varName, ta.name);
      else if (ta.table) varRow.set(varName, ta.name);
      else varType.set(varName, ta.name);
    }
    for (let i = 1; i < T.length; i++) {
      const t = T[i] as Tok;
      // x LIKE y / x LIKE LINE OF y
      if (t.upper === "LIKE" && isId(T[i - 1]) && !declared.has((T[i - 1] as Tok).upper))
        declared.set((T[i - 1] as Tok).upper, undefined);
      // DATA(x) and FINAL(x) anywhere in a statement
      if ((t.upper === "DATA" || t.upper === "FINAL") && T[i + 1]?.kind === "(" && isId(T[i + 2]))
        declared.set((T[i + 2] as Tok).upper, undefined);
    }
    // DATA(lo) = NEW zcl_x( ) / CAST zcl_x( )
    if (T[0]?.upper === "DATA" && T[1]?.kind === "(" && isId(T[2])) {
      const name = T[2].upper;
      const op = T.findIndex((t) => t.upper === "NEW" || t.upper === "CAST");
      const cls = op >= 0 ? T[op + 1] : undefined;
      if (cls && isId(cls) && cls.upper !== "#") varRef.set(name, cls.upper);
    }
    // LOOP AT lt INTO ls / READ TABLE lt INTO ls: ls gets lt's row type
    if ((k === "Loop" || k === "ReadTable") && T.length > 3) {
      const row = T[2] ? varRow.get(T[2].upper) : undefined;
      const into = T.findIndex(
        (t) => t.upper === "INTO" || t.upper === "ASSIGNING" || t.upper === "REFERENCE",
      );
      const target = into >= 0 ? declTarget(T, into + 1) : undefined;
      if (row && target) varType.set(target, row);
    }
    // SELECT ... FROM ztab ... INTO [TABLE] @DATA(x) / INTO [TABLE] @x
    if (k === "Select" || k === "SelectLoop") {
      const from = T.findIndex((t) => t.upper === "FROM");
      const table =
        from >= 0 && isId(T[from + 1]) && T[from + 1]?.kind !== "(" ? T[from + 1]?.upper : undefined;
      const into = T.findIndex((t) => t.upper === "INTO" || t.upper === "APPENDING");
      if (table && into >= 0) {
        const isTable = T[into + 1]?.upper === "TABLE" || T[into + 1]?.upper === "CORRESPONDING";
        const target = declTarget(T, into + 1);
        if (target && !varType.has(target) && !varRow.has(target)) {
          if (isTable) varRow.set(target, table);
          else varType.set(target, table);
        }
      }
    }
  }

  const refs: AbapRef[] = [];
  const dbFieldUses: SourceFacts["dbFieldUses"] = [];
  const structFieldUses: SourceFacts["structFieldUses"] = [];
  const add = (r: AbapRef) => refs.push(r);

  // Pass 2: references.
  for (const s of stmts) {
    const T = s.tokens;
    const k = s.kind;
    for (let i = 0; i < T.length; i++) {
      const t = T[i] as Tok;
      const prev = T[i - 1];
      const next = T[i + 1];
      if (t.kind === "=>" && isId(prev) && isId(next)) {
        const before = T[i - 2]?.upper;
        const memberKind =
          T[i + 2]?.kind === "(" || k === "CallMethod"
            ? "method"
            : before === "TYPE" || before === "OF" || before === "TO"
              ? "type"
              : "attribute";
        if (!next.upper.includes("~"))
          add({ kind: "classOrIntf", name: prev.upper, member: next.upper, memberKind, line: t.row });
        else add({ kind: "classOrIntf", name: prev.upper, line: t.row });
      } else if (
        t.kind === "->" &&
        isId(prev) &&
        isId(next) &&
        T[i - 2]?.kind !== "->" &&
        T[i - 2]?.kind !== "=>"
      ) {
        const owner = varRef.get(prev.upper);
        if (owner && !next.upper.includes("~")) {
          add({
            kind: "classOrIntf",
            name: owner,
            member: next.upper,
            memberKind: T[i + 2]?.kind === "(" ? "method" : "attribute",
            line: t.row,
          });
        }
      } else if (t.kind === "-" && isId(prev) && isId(next) && T[i - 2]?.kind !== "-") {
        const typeName =
          varType.get(prev.upper) ??
          (T[i - 2]?.upper === "TYPE" || workAreas.has(prev.upper) ? prev.upper : undefined);
        if (typeName) structFieldUses.push({ type: typeName, field: next.upper, line: t.row });
      } else if (t.upper === "TYPE" && k !== "Unknown" && k !== "CreateObject" && k !== "Message") {
        const ta = typeAfter(T, i);
        if (ta && T[ta.at + 1]?.kind !== "=>") {
          if (ta.ref) add({ kind: "classOrIntf", name: ta.name, line: T[ta.at]?.row ?? t.row });
          else if (T[ta.at + 1]?.kind === "-" && isId(T[ta.at + 2]))
            add({
              kind: "type",
              name: ta.name,
              member: T[ta.at + 2]?.upper,
              memberKind: "field",
              line: t.row,
            });
          else add({ kind: "type", name: ta.name, line: T[ta.at]?.row ?? t.row });
        }
      } else if (
        (t.upper === "NEW" ||
          t.upper === "CAST" ||
          t.upper === "CONV" ||
          t.upper === "VALUE" ||
          t.upper === "CORRESPONDING") &&
        isId(next) &&
        T[i + 2]?.kind === "(" &&
        next.upper !== "#"
      ) {
        add({
          kind: t.upper === "NEW" ? "class" : t.upper === "CAST" ? "classOrIntf" : "type",
          name: next.upper,
          line: next.row,
        });
      } else if (t.upper === "INHERITING" && next?.upper === "FROM" && isId(T[i + 2])) {
        add({ kind: "class", name: (T[i + 2] as Tok).upper, line: (T[i + 2] as Tok).row });
      } else if (t.upper === "FRIENDS" && (k === "ClassDefinition" || k === "ClassDeferred")) {
        // CLASS ... DEFINITION [GLOBAL|LOCAL] FRIENDS a b: every friend must exist (found by set M, M-B05-004).
        for (let j = i + 1; j < T.length && isId(T[j]); j++)
          add({ kind: "classOrIntf", name: (T[j] as Tok).upper, line: (T[j] as Tok).row });
      }
    }

    switch (k) {
      case "InterfaceDef":
        if (isId(T[1])) add({ kind: "intf", name: T[1].upper, line: T[1].row });
        break;
      case "CreateObject": {
        const ti = T.findIndex((x) => x.upper === "TYPE");
        if (ti >= 0 && isId(T[ti + 1]) && T[ti + 1]?.kind !== "(")
          add({ kind: "class", name: (T[ti + 1] as Tok).upper, line: (T[ti + 1] as Tok).row });
        break;
      }
      case "CallFunction": {
        const nameTok = T.find((x) => x.kind === "string");
        if (!nameTok) break;
        const fm = unquote(nameTok.str);
        const remote = T.some((x) => x.upper === "DESTINATION");
        add({ kind: "function", name: fm, line: nameTok.row, remote });
        let side: FuncParam["kind"] | undefined;
        for (let i = T.indexOf(nameTok) + 1; i < T.length; i++) {
          const x = T[i] as Tok;
          if (SECTION_SIDE[x.upper] && x.kind === "id" && T[i + 1]?.str !== "=") {
            side = SECTION_SIDE[x.upper];
            continue;
          }
          if (side && side !== "raising" && isId(x) && T[i + 1]?.str === "=" && T[i - 1]?.str !== "=") {
            add({
              kind: "function",
              name: fm,
              member: x.upper,
              memberKind: "param",
              paramSide: side,
              line: x.row,
              remote,
            });
          }
        }
        break;
      }
      case "Submit":
        if (isId(T[1]) && T[1].kind !== "(") add({ kind: "program", name: T[1].upper, line: T[1].row });
        break;
      case "CallTransaction":
      case "Leave": {
        const ti = T.findIndex((x) => x.upper === "TRANSACTION");
        const nt = ti >= 0 ? T[ti + 1] : undefined;
        if (nt?.kind === "string") add({ kind: "transaction", name: unquote(nt.str), line: nt.row });
        break;
      }
      case "Include":
        if (isId(T[1])) add({ kind: "include", name: T[1].upper, line: T[1].row });
        break;
      case "IncludeType":
        if (isId(T[2])) add({ kind: "type", name: T[2].upper, line: T[2].row });
        break;
      case "Tables":
        if (isId(T[1])) add({ kind: "table", name: T[1].upper, line: T[1].row });
        break;
      case "Message": {
        for (let i = 0; i < T.length; i++) {
          const x = T[i] as Tok;
          if (/^[AEISWX]\d{3}$/i.test(x.str) && T[i + 1]?.kind === "(" && isId(T[i + 2])) {
            add({ kind: "msgclass", name: (T[i + 2] as Tok).upper, line: x.row });
          }
          if (x.upper === "ID" && T[i + 1]?.kind === "string")
            add({ kind: "msgclass", name: unquote((T[i + 1] as Tok).str), line: x.row });
        }
        break;
      }
      default:
        break;
    }
    // MESSAGE-ID x on REPORT, PROGRAM, FUNCTION-POOL and CLASS DEFINITION (tokenized as MESSAGE - ID x)
    for (let i = 0; i + 3 < T.length; i++) {
      if (T[i]?.upper === "MESSAGE" && T[i + 1]?.kind === "-" && T[i + 2]?.upper === "ID" && isId(T[i + 3])) {
        add({ kind: "msgclass", name: (T[i + 3] as Tok).upper, line: (T[i + 3] as Tok).row });
      }
    }

    if (DB_KINDS.has(k)) {
      const tables: Tok[] = [];
      const writes = WRITE_KINDS.has(k);
      // In a write, FROM names the work area or internal table that supplies the rows (UPDATE ztab
      // FROM ls_row), except in DELETE FROM dbtab and inside a subquery.
      let depth = 0;
      for (let i = 0; i < T.length; i++) {
        const t = T[i] as Tok;
        if (t.kind === "(") depth++;
        else if (t.kind === ")") depth--;
        const nt = T[i + 1];
        if ((t.upper === "FROM" || t.upper === "JOIN") && isId(nt)) {
          if (writes && depth === 0 && !(k === "DeleteDatabase" && i === 1)) continue;
          tables.push(nt);
        }
      }
      let target: Tok | undefined;
      if (k === "UpdateDatabase" || k === "ModifyDatabase") target = T[1];
      else if (k === "InsertDatabase") target = T[1]?.upper === "INTO" ? T[2] : T[1];
      else if (k === "DeleteDatabase") target = T[1]?.upper === "FROM" ? T[2] : T[1];
      // MODIFY itab FROM wa and INSERT itab FROM wa read as database writes when the parser can't
      // tell itab is an internal table: a target the source declares as a data object is one,
      // unless it's typed as the table it's named after (DATA mara TYPE mara).
      if (writes && isId(target) && declared.has(target.upper)) {
        const typed = declared.get(target.upper);
        if (typed !== target.upper && !workAreas.has(target.upper)) target = undefined;
      }
      if (isId(target) && !tables.includes(target)) tables.push(target);
      const written = isId(target) ? target : undefined;
      const fields = new Set(T.filter((x) => x.kind === "id").map((x) => x.upper.replace(/^.*~/, "")));
      const rows = new Map<string, number>();
      for (const c of [...(s.sql?.selected ?? []), ...(s.sql?.columns ?? [])])
        if (!rows.has(c.name)) rows.set(c.name, c.row);
      // Columns as components of their table, where the table is certain: qualified by a known
      // alias, or the only source of a statement without subqueries.
      if (s.sql) {
        const byQualifier = new Map<string, string>();
        for (const t of s.sql.tables) {
          byQualifier.set(t.name, t.name);
          if (t.alias) byQualifier.set(t.alias, t.name);
        }
        const only = !s.sql.complex && s.sql.tables.length === 1 ? s.sql.tables[0]?.name : undefined;
        for (const c of [...s.sql.selected, ...s.sql.columns]) {
          const table = c.qualifier
            ? byQualifier.get(c.qualifier)
            : s.sql.aliases.has(c.name)
              ? undefined
              : only;
          if (table) add({ kind: "table", name: table, member: c.name, memberKind: "field", line: c.row });
        }
      }
      for (const tt of tables) {
        add({
          kind: "table",
          name: tt.upper,
          line: tt.row,
          ...(tt === written ? { write: true as const } : {}),
        });
        dbFieldUses.push({ table: tt.upper, fields, line: s.row, rows });
      }
    }
  }

  const facts: SourceFacts = { refs, localNames, dbFieldUses, structFieldUses };
  if (!parseCaching()) return facts;
  if (cache.size > 20_000) cache.clear();
  cache.set(source, facts);
  return facts;
}

/** Statements of a source, re-exported for scanners. */
export function statementsOf(source: string): Stmt[] {
  return parseAbap(source).stmts;
}
