import { parseAbap, type Stmt } from "@triage/core";

/**
 * Where a mutation can go in one ABAP source: method and form bodies, loops, the global class's
 * sections and method declarations, and the places a method is referenced. Built on core's
 * statement parser, so comments and string contents never count as code.
 */

type Tok = Stmt["tokens"][number];

export interface Body {
  /** METHOD, FORM, FUNCTION or MODULE, and its name (upper case). */
  kind: string;
  name: string;
  /** Rows of the opening and closing statements. */
  start: number;
  end: number;
  stmts: Stmt[];
}

export interface LoopBlock {
  kind: "Loop" | "Do" | "While";
  /** Rows of the opening statement and of its END statement. */
  start: number;
  openEnd: number;
  end: number;
  /** The body the loop is in. */
  body: Body;
}

export interface Param {
  name: string;
  section: "IMPORTING" | "EXPORTING" | "CHANGING" | "RETURNING";
  row: number;
  col: number;
  /** The type after TYPE, upper case, when it is one token. */
  type?: string | undefined;
  /** The name is written with a leading `!`. */
  escaped: boolean;
}

export interface MethodDecl {
  name: string;
  start: number;
  end: number;
  section?: "PUBLIC" | "PROTECTED" | "PRIVATE" | undefined;
  isStatic: boolean;
  /** Part of a chained `METHODS: a, b.` statement. */
  chained: boolean;
  /** REDEFINITION, ABSTRACT, FOR TESTING, FOR EVENT or a CONSTRUCTOR: never deleted or renamed. */
  special: boolean;
  params: Param[];
}

export interface AbapSource {
  text: string;
  lines: string[];
  stmts: Stmt[];
  bodies: Body[];
  loops: LoopBlock[];
  /** Global class only (a `CLASS … DEFINITION PUBLIC`). */
  decls: MethodDecl[];
  sections: Partial<Record<"PUBLIC" | "PROTECTED" | "PRIVATE", number>>;
  /** Row of the ENDCLASS closing the global definition, and of the one closing the implementation. */
  definitionEnd?: number | undefined;
  implementationEnd?: number | undefined;
  /** abaplint couldn't parse every statement. */
  unknown: number;
}

const OPEN: Record<string, string> = {
  MethodImplementation: "EndMethod",
  Form: "EndForm",
  FunctionModule: "EndFunction",
  Module: "EndModule",
};
const LOOPS: Record<string, string> = { Loop: "EndLoop", Do: "EndDo", While: "EndWhile" };
const PARAM_SECTIONS = new Set(["IMPORTING", "EXPORTING", "CHANGING", "RETURNING"]);
const SECTION_KINDS: Record<string, "PUBLIC" | "PROTECTED" | "PRIVATE"> = {
  Public: "PUBLIC",
  Protected: "PROTECTED",
  Private: "PRIVATE",
};

export const bare = (name: string) => name.replace(/^!/, "").toUpperCase();

function nameAfter(s: Stmt, keyword: string): string {
  const i = s.tokens.findIndex((t) => t.upper === keyword);
  return bare(s.tokens[i + 1]?.str ?? "");
}

export function parseParams(s: Stmt): Param[] {
  const out: Param[] = [];
  let section: Param["section"] | undefined;
  const t = s.tokens;
  for (let i = 0; i < t.length; i++) {
    const tok = t[i] as Tok;
    if (PARAM_SECTIONS.has(tok.upper)) {
      section = tok.upper as Param["section"];
      continue;
    }
    if (tok.upper === "RAISING" || tok.upper === "EXCEPTIONS") {
      section = undefined;
      continue;
    }
    if (!section || tok.kind !== "id") continue;
    const prev = t[i - 1];
    const next = t[i + 1];
    const wrapped = prev?.str === "(" && (t[i - 2]?.upper === "VALUE" || t[i - 2]?.upper === "REFERENCE");
    const typed = next?.upper === "TYPE" || next?.upper === "LIKE";
    const afterType =
      prev && ["TYPE", "LIKE", "TO", "OF", "REF", "LINE", "RANGE", "DEFAULT"].includes(prev.upper);
    if (!wrapped && !(typed && !afterType) && !tok.str.startsWith("!")) continue;
    if (afterType && !tok.str.startsWith("!")) continue;
    let j = i + 1;
    if (wrapped) j = i + 2; // past ")"
    const typeAt = t[j]?.upper === "TYPE" ? j + 1 : -1;
    const typeTok = typeAt > 0 ? t[typeAt] : undefined;
    out.push({
      name: bare(tok.str),
      section,
      row: tok.row,
      col: tok.col,
      type:
        typeTok && t[typeAt + 1]?.upper !== "OF" && t[typeAt + 1]?.upper !== "TO" ? typeTok.upper : undefined,
      escaped: tok.str.startsWith("!"),
    });
  }
  return out;
}

export function analyze(text: string): AbapSource {
  const parsed = parseAbap(text);
  const stmts = parsed.stmts;
  const lines = text.split("\n");
  const bodies: Body[] = [];
  const loops: LoopBlock[] = [];
  const decls: MethodDecl[] = [];
  const sections: AbapSource["sections"] = {};
  let definitionEnd: number | undefined;
  let implementationEnd: number | undefined;

  let body: Body | undefined;
  const loopStack: Array<{ kind: LoopBlock["kind"]; start: number; openEnd: number }> = [];
  let inGlobalDef = false;
  let section: MethodDecl["section"];
  let classDepth = 0;
  for (const s of stmts) {
    if (s.kind === "ClassDefinition") {
      classDepth++;
      if (/\bDEFINITION\b.*\bPUBLIC\b/.test(s.code) && !/\bDEFERRED\b|\bLOAD\b/.test(s.code))
        inGlobalDef = true;
      continue;
    }
    if (s.kind === "ClassImplementation") {
      classDepth++;
      continue;
    }
    if (s.kind === "EndClass") {
      classDepth = Math.max(0, classDepth - 1);
      if (inGlobalDef) {
        definitionEnd = s.row;
        inGlobalDef = false;
        section = undefined;
      } else implementationEnd = s.row;
      continue;
    }
    if (inGlobalDef) {
      const sec = SECTION_KINDS[s.kind];
      if (sec) {
        section = sec;
        sections[sec] = s.row;
        continue;
      }
      if (s.kind === "MethodDef") {
        const first = s.tokens[0]?.upper ?? "";
        const name = bare(
          s.tokens.find((t, i) => i > 0 && t.kind === "id" && s.tokens[i - 1]?.kind !== "colon")?.str ?? "",
        );
        const code = s.code;
        decls.push({
          name,
          start: s.row,
          end: s.endRow,
          section,
          isStatic: first === "CLASS-METHODS",
          // A chain element can't be deleted alone without breaking the chain (M-B01-052).
          chained: s.chained === true,
          special:
            /\b(REDEFINITION|ABSTRACT|FOR TESTING|FOR EVENT|FINAL)\b/.test(code) ||
            name === "CONSTRUCTOR" ||
            name === "CLASS_CONSTRUCTOR",
          params: parseParams(s),
        });
      }
      continue;
    }
    if (!body && OPEN[s.kind]) {
      const keyword = s.tokens[0]?.upper ?? "";
      body = { kind: keyword, name: nameAfter(s, keyword), start: s.row, end: s.endRow, stmts: [] };
      continue;
    }
    if (body && s.kind === OPEN[kindOf(body.kind)]) {
      body.end = s.row;
      bodies.push(body);
      body = undefined;
      loopStack.length = 0;
      continue;
    }
    if (!body) continue;
    body.stmts.push(s);
    if (LOOPS[s.kind]) loopStack.push({ kind: s.kind as LoopBlock["kind"], start: s.row, openEnd: s.endRow });
    else {
      const open = loopStack.at(-1);
      if (open && LOOPS[open.kind] === s.kind) {
        loopStack.pop();
        loops.push({ ...open, end: s.row, body });
      }
    }
  }
  void classDepth;
  return {
    text,
    lines,
    stmts,
    bodies,
    loops,
    decls,
    sections,
    definitionEnd,
    implementationEnd,
    unknown: parsed.unknown,
  };
}

function kindOf(keyword: string): string {
  return keyword === "FORM"
    ? "Form"
    : keyword === "FUNCTION"
      ? "FunctionModule"
      : keyword === "MODULE"
        ? "Module"
        : "MethodImplementation";
}

/** Leading whitespace of a row (1-based). */
export function indentOf(src: AbapSource, row: number): string {
  return /^\s*/.exec(src.lines[row - 1] ?? "")?.[0] ?? "";
}

/** The first statement row of a body that is not a declaration, or the body's END row. */
export function firstCodeRow(body: Body): number {
  const s = body.stmts.find(
    (x) => !["Data", "DataBegin", "DataEnd", "Constant", "FieldSymbol", "Types", "Statics"].includes(x.kind),
  );
  return s?.row ?? body.end;
}

export interface Edit {
  /** Insert `lines` before this row (1-based); `rows.length + 1` appends at the end. */
  before?: number | undefined;
  /** Delete rows from..to (inclusive). */
  remove?: { from: number; to: number } | undefined;
  lines?: string[] | undefined;
}

/**
 * Applies edits that don't overlap; returns the new text and a function mapping an old row to its
 * new row (undefined for removed rows).
 */
export function applyEdits(
  src: AbapSource,
  edits: Edit[],
): { text: string; rowOf: (old: number) => number | undefined } {
  const n = src.lines.length;
  const inserts = new Map<number, string[]>();
  const removed = new Set<number>();
  for (const e of edits) {
    if (e.remove) for (let r = e.remove.from; r <= e.remove.to; r++) removed.add(r);
    if (e.before !== undefined) inserts.set(e.before, [...(inserts.get(e.before) ?? []), ...(e.lines ?? [])]);
  }
  const out: string[] = [];
  const map = new Map<number, number>();
  for (let r = 1; r <= n + 1; r++) {
    for (const l of inserts.get(r) ?? []) out.push(l);
    if (r > n) break;
    if (removed.has(r)) continue;
    out.push(src.lines[r - 1] ?? "");
    map.set(r, out.length);
  }
  return { text: out.join("\n"), rowOf: (old) => map.get(old) };
}

export interface Reference {
  row: number;
  /** Row the statement starts on: abaplint may report there instead. */
  stmtRow: number;
  /** Row the statement ends on. abaplint reports a token's row, anywhere in the statement. */
  stmtEnd: number;
}

/** Every row of the statement a reference sits in. */
export function spanOf(r: Reference): number[] {
  const rows: number[] = [];
  for (let n = r.stmtRow; n <= Math.max(r.stmtRow, r.stmtEnd); n++) rows.push(n);
  return rows;
}

/**
 * References to method `name` in a source: `->name`, `=>name`, `CALL METHOD name` and, when
 * `bareCalls` is set (code inside the class or a subclass), `name(`.
 */
export function methodRefs(src: AbapSource, name: string, bareCalls: boolean): Reference[] {
  const out: Reference[] = [];
  for (const s of src.stmts) {
    if (s.kind === "MethodImplementation" || s.kind === "MethodDef" || s.kind === "EndMethod") continue;
    const t = s.tokens;
    for (let i = 0; i < t.length; i++) {
      const tok = t[i] as Tok;
      if (tok.kind !== "id" || tok.upper !== name) continue;
      const prev = t[i - 1];
      const next = t[i + 1];
      const viaArrow = prev?.kind === "->" || prev?.kind === "=>";
      const viaCall = prev?.upper === "METHOD" && t[i - 2]?.upper === "CALL";
      const bareCall = bareCalls && next?.str === "(" && !prev?.str.match(/^[-~]$/) && prev?.kind !== "->";
      const handler = prev?.upper === "HANDLER" || (prev?.str === "," && s.code.startsWith("SET HANDLER"));
      if (viaArrow || viaCall || bareCall || handler)
        out.push({ row: tok.row, stmtRow: s.row, stmtEnd: s.endRow });
    }
  }
  return out;
}

/** Named parameters passed in calls of `method`: rows where `param =` appears inside the call. */
export function namedArgs(src: AbapSource, method: string, param: string): Reference[] {
  const out: Reference[] = [];
  for (const s of src.stmts) {
    const t = s.tokens;
    for (let i = 0; i < t.length; i++) {
      const tok = t[i] as Tok;
      if (tok.kind !== "id" || tok.upper !== method) continue;
      const prev = t[i - 1];
      const callMethod = prev?.upper === "METHOD" && t[i - 2]?.upper === "CALL";
      if (!(prev?.kind === "->" || prev?.kind === "=>" || callMethod || t[i + 1]?.str === "(")) continue;
      if (callMethod) {
        for (let j = i + 1; j < t.length; j++) {
          const a = t[j] as Tok;
          if (a.upper === param && t[j + 1]?.str === "=")
            out.push({ row: a.row, stmtRow: s.row, stmtEnd: s.endRow });
        }
        continue;
      }
      if (t[i + 1]?.str !== "(") continue;
      let depth = 0;
      for (let j = i + 1; j < t.length; j++) {
        const a = t[j] as Tok;
        if (a.kind === "(") depth++;
        else if (a.kind === ")") {
          depth--;
          if (depth === 0) break;
        } else if (depth === 1 && a.kind === "id" && a.upper === param && t[j + 1]?.str === "=")
          out.push({ row: a.row, stmtRow: s.row, stmtEnd: s.endRow });
      }
    }
  }
  return out;
}

/** Replaces whole-identifier occurrences of `from` with `to` on the given rows (code tokens only). */
const ARG_KEYWORDS = new Set(["EXPORTING", "IMPORTING", "CHANGING", "TABLES", "EXCEPTIONS", "RECEIVING"]);

/**
 * Whether token `index` of a statement is the left side of `name = value` in an argument list: a
 * formal parameter of a call (`meth( a = x )`, `CALL FUNCTION f EXPORTING a = x`) or a component
 * in a constructor (`VALUE #( a = x )`). Such a name isn't the local variable of the same name.
 */
export function inArgumentList(stmt: Stmt, index: number): boolean {
  const T = stmt.tokens;
  if (T[index + 1]?.str !== "=") return false;
  let topLevel = false;
  const stack: boolean[] = [];
  for (let i = 0; i < index; i++) {
    const t = T[i] as Tok;
    const prev = T[i - 1];
    if (t.str.endsWith("(")) {
      const attached = prev !== undefined && prev.row === t.row && prev.col + prev.str.length === t.col;
      stack.push(attached || t.str.length > 1);
    } else if (t.str.startsWith(")")) stack.pop();
    else if (stack.length === 0 && ARG_KEYWORDS.has(t.upper)) topLevel = true;
  }
  return stack.length > 0 ? (stack[stack.length - 1] as boolean) : topLevel;
}

export function renameTokens(
  src: AbapSource,
  from: string,
  to: string,
  inRows: (row: number) => boolean,
  keep: (stmt: Stmt, index: number) => boolean = () => false,
): { text: string; count: number } {
  const byRow = new Map<number, Array<{ col: number; len: number; bang: boolean }>>();
  let count = 0;
  for (const s of src.stmts) {
    s.tokens.forEach((t, i) => {
      if (t.kind !== "id" || bare(t.str) !== from || !inRows(t.row) || keep(s, i)) return;
      const prev = s.tokens[i - 1];
      // A component (`x-name`, `x~name`) or another object's attribute (`x->name`), not the name.
      // The component dash is attached; `a - name` is a subtraction (found by set M, M-H1-055).
      const attached = prev !== undefined && prev.row === t.row && prev.col + prev.str.length === t.col;
      if (
        prev &&
        (((prev.str === "-" || prev.kind === "-") && attached) ||
          prev.str === "~" ||
          prev.kind === "->" ||
          prev.kind === "=>")
      )
        return;
      const list = byRow.get(t.row) ?? [];
      list.push({ col: t.col, len: t.str.length, bang: t.str.startsWith("!") });
      byRow.set(t.row, list);
      count++;
    });
  }
  const lines = [...src.lines];
  for (const [row, hits] of byRow) {
    let line = lines[row - 1] ?? "";
    for (const h of hits.sort((a, b) => b.col - a.col)) {
      const at = h.col - 1;
      const original = line.slice(at, at + h.len);
      if (bare(original) !== from) continue; // positions didn't line up: leave the row alone
      line = `${line.slice(0, at)}${h.bang ? "!" : ""}${matchCase(original.replace(/^!/, ""), to)}${line.slice(at + h.len)}`;
    }
    lines[row - 1] = line;
  }
  return { text: lines.join("\n"), count };
}

function matchCase(sample: string, name: string): string {
  return sample === sample.toUpperCase() ? name.toUpperCase() : name.toLowerCase();
}
