import type { CodeRule } from "../model/types";
import { normLine, parseAbap, type Stmt, type Tok } from "./parse";
import { scanSecrets } from "./secrets";

/**
 * Code rules (check 8). Each hit carries a fingerprint built from the rule and the normalized
 * statement, so a hit that also exists in the target's current version is recognised as
 * pre-existing even when lines moved.
 */

export interface RuleHit {
  rule: CodeRule;
  line: number;
  message: string;
  fingerprint: string;
}

const LOOP_OPEN = new Set(["Loop", "Do", "While", "SelectLoop", "LoopAtScreen", "Provide", "WithLoop"]);
const LOOP_CLOSE = new Set(["EndLoop", "EndDo", "EndWhile", "EndSelect", "EndProvide", "EndWith"]);
const PROC_EDGE = new Set([
  "MethodImplementation",
  "EndMethod",
  "Form",
  "EndForm",
  "FunctionModule",
  "EndFunction",
  "Module",
  "EndModule",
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
const SANITIZERS = new Set([
  "ESCAPE_QUOTES",
  "ESCAPE_QUOTES_STR",
  "QUOTE",
  "QUOTE_STR",
  "CHECK_TABLE_NAME_STR",
  "CHECK_TABLE_NAME_TAB",
  "CHECK_TABLE_OR_VIEW_NAME_STR",
  "CHECK_TABLE_OR_VIEW_NAME_TAB",
  "CHECK_WHITELIST_STR",
  "CHECK_WHITELIST_TAB",
  "CHECK_ALLOWLIST_STR",
  "CHECK_ALLOWLIST_TAB",
  "CHECK_COLUMN_NAME",
  "CHECK_INT_VALUE",
  "CHECK_CHAR_LITERAL",
  "ESCAPE_CHARACTERS",
]);
const INPUT_PREFIX = /^(IV|I|IS|IT|IM|PI|PV|P|S|SO|PA|IR|ID|IO|CV|C)_/;
const ADBC = /\bCL_SQL_(STATEMENT|CONNECTION|PREPARED_STATEMENT|RESULT_SET)\b/;

function hit(rule: CodeRule, s: Stmt, message: string, lines: string[]): RuleHit {
  return { rule, line: s.row, message, fingerprint: `${rule}|${s.code || normLine(lines[s.row - 1])}` };
}

/** `!name` declares a parameter whose name would otherwise read as a keyword; uses omit the `!`. */
const unescapeName = (name: string) => (name.startsWith("!") ? name.slice(1) : name);

/** Parameter names declared by METHODS / CLASS-METHODS statements, per method. */
function methodParams(stmts: readonly Stmt[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const s of stmts) {
    if (s.kind !== "MethodDef") continue;
    const T = s.tokens;
    const name = T[1]?.upper;
    if (!name) continue;
    out.set(name, paramNames(T));
  }
  return out;
}

function paramNames(T: readonly Tok[]): Set<string> {
  const names = new Set<string>();
  for (let i = 0; i < T.length; i++) {
    const t = T[i] as Tok;
    if ((t.upper === "VALUE" || t.upper === "REFERENCE") && T[i + 1]?.kind === "(" && T[i + 2]?.kind === "id")
      names.add(unescapeName((T[i + 2] as Tok).upper));
    else if (t.kind === "id" && (T[i + 1]?.upper === "TYPE" || T[i + 1]?.upper === "LIKE"))
      names.add(unescapeName(t.upper));
  }
  return names;
}

function formParams(T: readonly Tok[]): Set<string> {
  const names = new Set<string>();
  let on = false;
  for (let i = 0; i < T.length; i++) {
    const u = T[i]?.upper ?? "";
    if (u === "USING" || u === "CHANGING" || u === "TABLES") {
      on = true;
      continue;
    }
    if (!on) continue;
    if (u === "TYPE" || u === "LIKE" || u === "STRUCTURE") {
      i++;
      continue;
    }
    if (T[i]?.kind === "id" && u !== "VALUE") names.add(unescapeName(u));
  }
  return names;
}

interface Procedure {
  start: number;
  end: number;
  inputs: Set<string>;
}

function procedures(stmts: readonly Stmt[], fmInputs: ReadonlySet<string>): Procedure[] {
  const params = methodParams(stmts);
  const global = new Set<string>();
  for (const s of stmts)
    if ((s.kind === "Parameter" || s.kind === "SelectOption") && s.tokens[1]) global.add(s.tokens[1].upper);
  const out: Procedure[] = [];
  let cur: Procedure | undefined;
  stmts.forEach((s, i) => {
    if (s.kind === "MethodImplementation") {
      cur = {
        start: i,
        end: stmts.length,
        inputs: new Set([...global, ...(params.get(s.tokens[1]?.upper ?? "") ?? [])]),
      };
    } else if (s.kind === "Form") {
      cur = { start: i, end: stmts.length, inputs: new Set([...global, ...formParams(s.tokens)]) };
    } else if (s.kind === "FunctionModule") {
      cur = { start: i, end: stmts.length, inputs: new Set([...global, ...fmInputs]) };
    } else if ((s.kind === "EndMethod" || s.kind === "EndForm" || s.kind === "EndFunction") && cur) {
      cur.end = i;
      out.push(cur);
      cur = undefined;
    }
  });
  if (cur) out.push(cur);
  if (out.length === 0) out.push({ start: 0, end: stmts.length, inputs: new Set([...global, ...fmInputs]) });
  return out;
}

/** Identifiers in a token run that are not inside a sanitizer call. */
function operands(T: readonly Tok[]): { ids: string[]; sanitized: boolean } {
  const ids: string[] = [];
  let depth = 0;
  let sanitizedDepth = -1;
  let sanitized = false;
  for (let i = 0; i < T.length; i++) {
    const t = T[i] as Tok;
    if (t.upper === "CL_ABAP_DYN_PRG" && T[i + 1]?.kind === "=>" && SANITIZERS.has(T[i + 2]?.upper ?? "")) {
      sanitized = true;
      sanitizedDepth = depth;
      i += 2;
      continue;
    }
    if (t.kind === "(") depth++;
    else if (t.kind === ")") {
      depth--;
      if (depth === sanitizedDepth) sanitizedDepth = -1;
    } else if (t.kind === "id" && sanitizedDepth < 0) ids.push(t.upper);
  }
  return { ids, sanitized };
}

function taintedVars(stmts: readonly Stmt[], proc: Procedure): Set<string> {
  const tainted = new Set<string>(proc.inputs);
  const isInput = (v: string) => tainted.has(v) || INPUT_PREFIX.test(v);
  for (let round = 0; round < 3; round++) {
    for (let i = proc.start; i < proc.end; i++) {
      const s = stmts[i] as Stmt;
      const T = s.tokens;
      let target: string | undefined;
      let rhs: readonly Tok[] = [];
      if (s.kind === "Concatenate") {
        const into = T.findIndex((t) => t.upper === "INTO");
        target = T[into + 1]?.upper;
        rhs = T.slice(1, into);
      } else if (s.kind === "Append" || s.kind === "InsertInternal") {
        const to = T.findIndex((t) => t.upper === "TO" || t.upper === "INTO");
        target = to >= 0 ? (T[to + 1]?.upper === "TABLE" ? T[to + 2]?.upper : T[to + 1]?.upper) : undefined;
        rhs = T.slice(1, to);
      } else {
        const eq = T.findIndex((t) => t.str === "=" || t.str === "&&=");
        if (eq > 0 && eq <= 4) {
          target = T.slice(0, eq)
            .filter((t) => t.kind === "id" && t.upper !== "DATA")
            .pop()?.upper;
          rhs = T.slice(eq + 1);
          if (T[eq]?.str === "&&=" && target && tainted.has(target)) continue;
        }
      }
      if (!target) continue;
      const { ids } = operands(rhs);
      if (ids.some((v) => v !== target && isInput(v))) tainted.add(target);
    }
  }
  return tainted;
}

function dynamicHits(stmts: readonly Stmt[], fmInputs: ReadonlySet<string>, lines: string[]): RuleHit[] {
  const out: RuleHit[] = [];
  for (const proc of procedures(stmts, fmInputs)) {
    let tainted: Set<string> | undefined;
    for (let i = proc.start; i < proc.end; i++) {
      const s = stmts[i] as Stmt;
      if (!DB_KINDS.has(s.kind)) continue;
      const T = s.tokens;
      for (let j = 0; j + 2 < T.length; j++) {
        const kw = T[j]?.upper ?? "";
        const isWhereLike = kw === "WHERE" || kw === "SET" || kw === "HAVING";
        const isTableLike =
          kw === "FROM" ||
          kw === "JOIN" ||
          kw === "UPDATE" ||
          kw === "MODIFY" ||
          kw === "INTO" ||
          kw === "DELETE" ||
          kw === "INSERT";
        if (
          !(isWhereLike || isTableLike) ||
          T[j + 1]?.kind !== "(" ||
          T[j + 2]?.kind !== "id" ||
          T[j + 3]?.kind !== ")"
        )
          continue;
        const v = (T[j + 2] as Tok).upper;
        tainted ??= taintedVars(stmts, proc);
        if (tainted.has(v) || INPUT_PREFIX.test(v)) {
          const what = isWhereLike ? `dynamic ${kw} clause` : "dynamic table name";
          out.push(
            hit(
              "dynamic_where",
              s,
              `The ${what} (${v.toLowerCase()}) is built from input without escaping`,
              lines,
            ),
          );
          break;
        }
      }
    }
  }
  return out;
}

export interface RuleScanOptions {
  /** The object is a remote-enabled function module. */
  rfc?: boolean | undefined;
  /** Importing, changing and tables parameters of a function module (input for taint). */
  fmInputs?: readonly string[] | undefined;
}

export function scanCodeRules(source: string, opts: RuleScanOptions = {}): RuleHit[] {
  const { stmts, lines } = parseAbap(source);
  const out: RuleHit[] = [];
  const loops: string[] = [];
  let adbcSeen = false;

  for (const s of stmts) {
    const k = s.kind;
    if (PROC_EDGE.has(k)) loops.length = 0;
    const inLoop = loops.length > 0;
    const inNonSelectLoop = loops.some((l) => l !== "SelectLoop");

    if ((k === "Select" || k === "SelectLoop") && inNonSelectLoop) {
      out.push(
        hit("select_in_loop", s, "SELECT inside a loop: one database round trip per iteration", lines),
      );
    }
    const isCommit =
      k === "Commit" ||
      (k === "CallFunction" &&
        s.tokens.some((t) => t.kind === "string" && /^'BAPI_TRANSACTION_COMMIT'$/i.test(t.str)));
    if (isCommit && inLoop)
      out.push(hit("commit_in_loop", s, "COMMIT WORK inside a loop breaks the logical unit of work", lines));

    if (k === "Break" || (k === "Unknown" && /^BREAK(-POINT)?\b/.test(s.code))) {
      const isCheckpoint = /^BREAK - POINT ID\b|^BREAK-POINT ID\b/.test(s.code);
      if (!isCheckpoint) out.push(hit("breakpoint", s, "Hard-coded breakpoint", lines));
    }
    if (k === "ExecSQL" || (k === "Unknown" && /^EXEC SQL\b/.test(s.code))) {
      out.push(hit("native_sql", s, "Native SQL (EXEC SQL) bypasses the database interface", lines));
    } else if (
      ADBC.test(s.code) &&
      (/\bNEW CL_SQL_|CREATE OBJECT|CL_SQL_CONNECTION =>/.test(s.code) || !adbcSeen)
    ) {
      adbcSeen = true;
      out.push(hit("native_sql", s, "Native SQL through ADBC (CL_SQL_*)", lines));
    } else if (/-> EXECUTE_(QUERY|UPDATE|DDL|PROCEDURE) \(/.test(s.code) && adbcSeen) {
      out.push(hit("native_sql", s, "Native SQL statement executed through ADBC", lines));
    }

    if (LOOP_OPEN.has(k)) loops.push(k);
    else if (LOOP_CLOSE.has(k)) loops.pop();
  }

  out.push(...dynamicHits(stmts, new Set((opts.fmInputs ?? []).map((n) => n.toUpperCase())), lines));

  for (const sh of scanSecrets(stmts, lines)) {
    out.push({
      rule: "secret",
      line: sh.line,
      message: `Hard-coded credential (${sh.kind.replace(/_/g, " ")})`,
      fingerprint: `secret|${sh.valueHash}`,
    });
  }

  if (opts.rfc && !stmts.some((s) => s.kind === "AuthorityCheck")) {
    const fm = stmts.find((s) => s.kind === "FunctionModule");
    out.push({
      rule: "rfc_no_authority",
      line: fm?.row ?? 1,
      message: "Remote-enabled function module without AUTHORITY-CHECK",
      fingerprint: "rfc_no_authority",
    });
  }
  return out.sort((a, b) => a.line - b.line || (a.rule < b.rule ? -1 : 1));
}
