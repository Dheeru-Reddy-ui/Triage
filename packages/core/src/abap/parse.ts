import { ABAPParser, MemoryFile, Nodes } from "@abaplint/core";

type StatementNode = Nodes.StatementNode;
type ExpressionNode = Nodes.ExpressionNode;

/**
 * Single-file ABAP parsing on top of abaplint's statement parser. Gives every statement its kind
 * (abaplint statement class name), its tokens with a simple kind, and the row the statement starts
 * on. Comments and string literals are kept apart, so scanners never match inside them.
 * Results are memoized by source text.
 */

export type TokKind =
  | "id"
  | "string"
  | "template"
  | "comment"
  | "pragma"
  | "punct"
  | "colon"
  | "=>"
  | "->"
  | "("
  | ")"
  | "-"
  | "["
  | "]"
  | "other";

export interface Tok {
  str: string;
  upper: string;
  row: number;
  col: number;
  kind: TokKind;
}

/** A column an SQL statement names. */
export interface SqlColumn {
  /** Alias or table name before `~`, upper-cased; absent for a plain column. */
  qualifier?: string | undefined;
  name: string;
  row: number;
}

/** What an ABAP SQL statement reads or writes, from abaplint's expression tree. */
export interface SqlInfo {
  /** Database tables and views, with their aliases. */
  tables: Array<{ name: string; alias?: string | undefined }>;
  /** Columns named in the select list. */
  selected: SqlColumn[];
  /** Columns named in WHERE, ON, GROUP BY, HAVING, ORDER BY and SET. */
  columns: SqlColumn[];
  /** Names the select list introduces with AS, which ORDER BY and HAVING may use. */
  aliases: Set<string>;
  /** A dynamic data source or a subquery: which table a plain column belongs to is not certain. */
  complex: boolean;
}

export interface Stmt {
  /** abaplint statement class, e.g. Select, Loop, EndLoop, Commit, CallFunction, Unknown. */
  kind: string;
  /** Row of the statement's own first token (after a chain colon, if any). */
  row: number;
  endRow: number;
  /** Tokens without comments and pragmas, chain prefix included. */
  tokens: Tok[];
  /** Upper-cased code without string contents and comments, single-spaced: for fingerprints and regexes. */
  code: string;
  /** Original statement text. */
  text: string;
  /** For ABAP SQL statements: tables and the columns they name. */
  sql?: SqlInfo | undefined;
  /** One element of a colon chain (`METHODS: a, b.`); the chain prefix is in `tokens`, the colon isn't. */
  chained?: true;
}

export interface ParsedSource {
  stmts: Stmt[];
  lines: string[];
  /** Statements abaplint could not parse. */
  unknown: number;
}

function tokKind(name: string): TokKind {
  if (name.includes("StaticArrow")) return "=>";
  if (name.includes("InstanceArrow")) return "->";
  if (name.includes("ParenLeft")) return "(";
  if (name.includes("ParenRight")) return ")";
  if (name.includes("BracketLeft")) return "[";
  if (name.includes("BracketRight")) return "]";
  if (name === "Dash") return "-";
  if (name === "StringToken") return "string";
  if (name.startsWith("StringTemplate")) return "template";
  if (name === "Comment") return "comment";
  if (name === "Pragma") return "pragma";
  if (name === "Identifier") return "id";
  if (name === "Punctuation") return "punct";
  if (name === "Colon") return "colon";
  return "other";
}

const SQL_KINDS = new Set([
  "Select",
  "SelectLoop",
  "UpdateDatabase",
  "ModifyDatabase",
  "InsertDatabase",
  "DeleteDatabase",
  "OpenCursor",
]);
// Parts of a statement that name host variables or targets, never columns.
const SQL_SKIP = new Set([
  "SQLIntoTable",
  "SQLIntoStructure",
  "SQLIntoList",
  "SQLTarget",
  "SQLUpTo",
  "SQLOffset",
  "Dynamic",
]);

function sqlColumn(n: ExpressionNode): SqlColumn | undefined {
  const text = n.concatTokens().replace(/\s+/g, "").toUpperCase();
  const at = text.lastIndexOf("~");
  const name = at >= 0 ? text.slice(at + 1) : text;
  if (!/^[A-Z_/][A-Z0-9_/]*$/.test(name)) return undefined;
  return { qualifier: at >= 0 ? text.slice(0, at) : undefined, name, row: n.getFirstToken().getRow() };
}

function sqlInfo(node: StatementNode): SqlInfo {
  const info: SqlInfo = { tables: [], selected: [], columns: [], aliases: new Set(), complex: false };
  let froms = 0;
  const walk = (n: StatementNode | ExpressionNode, inList: boolean, inSource: boolean) => {
    for (const c of n.getChildren()) {
      if (!(c instanceof Nodes.ExpressionNode)) continue;
      const kind = c.get().constructor.name;
      if (SQL_SKIP.has(kind)) continue;
      if (kind === "SQLFrom") froms++;
      if (kind === "SQLFromSource") {
        const db = c
          .getChildren()
          .find((x) => x instanceof Nodes.ExpressionNode && x.get().constructor.name === "DatabaseTable");
        const as = c
          .getChildren()
          .find((x) => x instanceof Nodes.ExpressionNode && x.get().constructor.name === "SQLAsName");
        if (db)
          info.tables.push({
            name: db.concatTokens().toUpperCase(),
            alias: as?.concatTokens().toUpperCase(),
          });
        else info.complex = true;
        continue;
      }
      if (kind === "DatabaseTable") {
        info.tables.push({ name: c.concatTokens().toUpperCase() });
        continue;
      }
      if (kind === "SQLFieldList" || kind === "SQLFieldListLoop") {
        walk(c, true, inSource);
        continue;
      }
      if (kind === "SQLAsName" && inList) {
        info.aliases.add(c.concatTokens().toUpperCase());
        continue;
      }
      if (kind === "SQLSource") {
        walk(c, inList, true);
        continue;
      }
      // A plain name inside a host expression is a variable; a qualified one (a~col) is a column.
      if ((kind === "SQLFieldName" && !inSource) || kind === "SQLAliasField") {
        const col = sqlColumn(c);
        if (col) (inList ? info.selected : info.columns).push(col);
        continue;
      }
      walk(c, inList, inSource);
    }
  };
  walk(node, false, false);
  if (froms > 1) info.complex = true;
  return info;
}

function toStmt(node: StatementNode): Stmt {
  const all = node.getTokens();
  const colon = node.getColon();
  const tokens: Tok[] = [];
  for (const t of all) {
    const kind = tokKind(t.constructor.name);
    if (kind === "comment" || kind === "pragma") continue;
    const str = t.getStr();
    tokens.push({ str, upper: str.toUpperCase(), row: t.getRow(), col: t.getCol(), kind });
  }
  let row = node.getStart().getRow();
  if (colon) {
    const after = all.find(
      (t) => t.getRow() > colon.getRow() || (t.getRow() === colon.getRow() && t.getCol() > colon.getCol()),
    );
    if (after) row = after.getRow();
  }
  const code = tokens
    .filter((t) => t.kind !== "punct" || t.str !== ".")
    .map((t) => (t.kind === "string" || t.kind === "template" ? "'_'" : t.upper))
    .join(" ");
  const kind = node.get().constructor.name;
  return {
    kind,
    row,
    endRow: node.getEnd().getRow(),
    tokens,
    code,
    text: node.concatTokens(),
    sql: SQL_KINDS.has(kind) ? sqlInfo(node) : undefined,
    ...(colon ? { chained: true as const } : {}),
  };
}

const cache = new Map<string, ParsedSource>();
const parser = new ABAPParser();

/**
 * Whether parses are kept for the next ask. A pass over a system's whole history reads each old
 * version once: kept, they'd fill the heap with token lists nobody reads again.
 */
let caching = true;
export const parseCaching = () => caching;

/** Runs `fn` without keeping what it parses (sources and facts read while caching are still served). */
export function uncached<T>(fn: () => T): T {
  const was = caching;
  caching = false;
  try {
    return fn();
  } finally {
    caching = was;
  }
}

export function parseAbap(source: string): ParsedSource {
  const hit = cache.get(source);
  if (hit) return hit;
  const file = parser.parse([new MemoryFile("zsource.prog.abap", source)]).output[0];
  const stmts = (file?.getStatements() ?? [])
    .filter((s) => {
      const k = s.get().constructor.name;
      return k !== "Comment" && k !== "Empty";
    })
    .map(toStmt);
  const result: ParsedSource = {
    stmts,
    lines: source.split(/\r?\n/),
    unknown: stmts.filter((s) => s.kind === "Unknown").length,
  };
  if (!caching) return result;
  if (cache.size > 20_000) cache.clear();
  cache.set(source, result);
  return result;
}

/** Normalized text of a source line, for fingerprints that survive line shifts. */
export function normLine(line: string | undefined): string {
  return (line ?? "").replace(/".*$/, "").trim().replace(/\s+/g, " ").toUpperCase();
}
