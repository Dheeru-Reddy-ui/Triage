import { parseAbap, type Tok } from "../abap/parse";
import { type AbapIssue, type CheckOptions, compareStates, type WorkspaceFile } from "../abap/workspace";

/**
 * Fix suggestions for clean-core uses (plan P10): a patch that moves code from an SAP object to its
 * successor is shown only when abaplint finds nothing new in the target with it applied. Patches
 * come from a model, or for the simplest case from rules: an ABAP SQL read of one SAP table whose
 * successor is a released CDS view with a known field mapping. The rule keeps each column's old
 * name as its alias, so the code that reads the result doesn't change.
 */

/** Successor CDS views of common SAP tables, with the fields each column maps to. */
export const FIELD_MAPS: Record<string, { view: string; fields: Record<string, string> }> = {
  "TABL:BSEG": {
    view: "DDLS:I_OPERATIONALACCTGDOCITEM",
    fields: {
      BUKRS: "CompanyCode",
      BELNR: "AccountingDocument",
      GJAHR: "FiscalYear",
      BUZEI: "AccountingDocumentItem",
      KUNNR: "Customer",
      LIFNR: "Supplier",
      HKONT: "GLAccount",
      DMBTR: "AmountInCompanyCodeCurrency",
      WRBTR: "AmountInTransactionCurrency",
      SHKZG: "DebitCreditCode",
      KOART: "FinancialAccountType",
      ZUONR: "AssignmentReference",
      SGTXT: "DocumentItemText",
      KOSTL: "CostCenter",
      AUGDT: "ClearingDate",
    },
  },
  "TABL:KNA1": {
    view: "DDLS:I_CUSTOMER",
    fields: {
      KUNNR: "Customer",
      NAME1: "CustomerName",
      LAND1: "Country",
      ORT01: "CityName",
      PSTLZ: "PostalCode",
      KTOKD: "CustomerAccountGroup",
      ERDAT: "CreationDate",
      ERNAM: "CreatedByUser",
    },
  },
  "TABL:MARA": {
    view: "DDLS:I_PRODUCT",
    fields: {
      MATNR: "Product",
      MTART: "ProductType",
      MATKL: "ProductGroup",
      MEINS: "BaseUnit",
      ERSDA: "CreationDate",
      ERNAM: "CreatedByUser",
      BRGEW: "GrossWeight",
      NTGEW: "NetWeight",
      GEWEI: "WeightUnit",
      SPART: "Division",
    },
  },
  "TABL:T001": {
    view: "DDLS:I_COMPANYCODE",
    fields: {
      BUKRS: "CompanyCode",
      BUTXT: "CompanyCodeName",
      WAERS: "Currency",
      LAND1: "Country",
      ORT01: "CityName",
      SPRAS: "Language",
      KTOPL: "ChartOfAccounts",
      PERIV: "FiscalYearVariant",
    },
  },
  "TABL:VBAK": {
    view: "DDLS:I_SALESDOCUMENT",
    fields: {
      VBELN: "SalesDocument",
      AUART: "SalesDocumentType",
      ERDAT: "CreationDate",
      ERNAM: "CreatedByUser",
      KUNNR: "SoldToParty",
      NETWR: "TotalNetAmount",
      WAERK: "TransactionCurrency",
      VKORG: "SalesOrganization",
      VTWEG: "DistributionChannel",
      SPART: "OrganizationDivision",
      AUDAT: "SalesDocumentDate",
    },
  },
};

export type RuleFix = { after: string; statements: number; view: string } | { declined: string };

const READS = new Set(["Select", "SelectLoop", "OpenCursor"]);
/** Where a FIELDS list ends: the clauses that can follow it. */
const CLAUSE_END = new Set([
  "INTO",
  "APPENDING",
  "WHERE",
  "GROUP",
  "HAVING",
  "ORDER",
  "UNION",
  "UP",
  "BYPASSING",
  "CONNECTION",
  "PACKAGE",
]);

interface Edit {
  row: number;
  col: number;
  len: number;
  text: string;
}

/**
 * Rewrites every ABAP SQL read of `table` in `source` to its successor view. Declines (and changes
 * nothing) when one of them can't be rewritten safely: `SELECT *`, a join or subquery, the old
 * syntax without commas and escaped host variables, or a column the field map doesn't cover.
 */
export function ruleFix(source: string, table: string): RuleFix {
  const map = FIELD_MAPS[table];
  if (!map) return { declined: `no field mapping is known for ${table}` };
  const name = table.slice(5).toUpperCase();
  const view = map.view.slice(5).toLowerCase();
  const { stmts } = parseAbap(source);
  const edits: Edit[] = [];
  let statements = 0;
  for (const s of stmts) {
    if (!READS.has(s.kind) || !s.sql?.tables.some((t) => t.name.toUpperCase() === name)) continue;
    if (s.sql.tables.length !== 1 || s.sql.complex)
      return { declined: `line ${s.row} reads ${name} in a join or subquery` };
    const T = s.tokens;
    const strict = T.some((t) => t.str.startsWith("@") || t.str === ",");
    if (!strict) return { declined: `line ${s.row} uses the old SQL syntax` };
    const alias = s.sql.tables[0]?.alias?.toUpperCase();
    const qualifiers = new Set([name, ...(alias ? [alias] : [])]);
    const from = T.findIndex((t, i) => t.upper === "FROM" && T[i + 1]?.upper === name);
    if (from < 0) return { declined: `line ${s.row}: the table isn't named after FROM` };
    const tableTok = T[from + 1] as Tok;
    edits.push({ row: tableTok.row, col: tableTok.col, len: tableTok.str.length, text: view });
    // The select list: after SELECT [SINGLE] [DISTINCT] up to FROM, or after FIELDS.
    const fieldsAt = T.findIndex((t) => t.upper === "FIELDS");
    let listStart = fieldsAt >= 0 ? fieldsAt + 1 : 1;
    while (["SINGLE", "DISTINCT"].includes(T[listStart]?.upper ?? "")) listStart++;
    let listEnd = fieldsAt >= 0 ? T.findIndex((t, i) => i > fieldsAt && CLAUSE_END.has(t.upper)) : from;
    if (listEnd < 0) listEnd = T.length;
    for (let i = listStart; i < listEnd; i++) {
      const t = T[i] as Tok;
      if (t.str === "*" || t.upper.endsWith("~*")) return { declined: `line ${t.row} selects every column` };
    }
    const inList = (i: number) => i >= listStart && i < listEnd;
    for (let i = 0; i < T.length; i++) {
      const t = T[i] as Tok;
      if (t.kind !== "id" || i === from + 1) continue;
      const prev = T[i - 1];
      if (prev?.str.startsWith("@") || t.str.startsWith("@")) continue;
      const [q, col] = t.upper.includes("~")
        ? (t.upper.split("~") as [string, string])
        : [undefined, t.upper];
      if (q && !qualifiers.has(q)) continue;
      const isColumn =
        q !== undefined ||
        s.sql.selected.some((c) => c.name.toUpperCase() === col && !c.qualifier) ||
        s.sql.columns.some((c) => c.name.toUpperCase() === col && !c.qualifier);
      if (!isColumn) continue;
      // An alias the list introduces is not a column of the table.
      if (s.sql.aliases.has(col) && !inList(i)) continue;
      const mapped = map.fields[col];
      if (!mapped) return { declined: `line ${t.row}: no mapping for ${name}-${col}` };
      const qualified = q ? `${q === name ? view : (alias ?? "").toLowerCase()}~${mapped}` : mapped;
      const next = T[i + 1];
      const aliased = next?.upper === "AS";
      const text = inList(i) && !aliased ? `${qualified} AS ${col.toLowerCase()}` : qualified;
      edits.push({ row: t.row, col: t.col, len: t.str.length, text });
    }
    statements++;
  }
  if (statements === 0) return { declined: `the code doesn't read ${name} with ABAP SQL` };
  return { after: applyEdits(source, edits), statements, view: map.view };
}

/** Applies token edits (rows and columns 1-based, as the parser reports them), last first. */
function applyEdits(source: string, edits: Edit[]): string {
  const lines = source.split("\n");
  const sorted = [...edits].sort((a, b) => b.row - a.row || b.col - a.col);
  for (const e of sorted) {
    const line = lines[e.row - 1];
    if (line === undefined) continue;
    lines[e.row - 1] = line.slice(0, e.col - 1) + e.text + line.slice(e.col - 1 + e.len);
  }
  return lines.join("\n");
}

/** A model's patch: whole lines replaced, each edit naming the lines it expects to find. */
export interface LineEdit {
  /** 1-based first line replaced. */
  line: number;
  /** The lines expected there now, compared without leading and trailing blanks. */
  old: string[];
  new: string[];
}

export type LineEditResult = { after: string } | { declined: string };

export function applyLineEdits(source: string, edits: readonly LineEdit[]): LineEditResult {
  const lines = source.split("\n");
  const sorted = [...edits].sort((a, b) => b.line - a.line);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1] as LineEdit;
    const b = sorted[i] as LineEdit;
    if (b.line + b.old.length > a.line) return { declined: "the patch's edits overlap" };
  }
  for (const e of sorted) {
    if (e.line < 1 || e.line - 1 + e.old.length > lines.length)
      return { declined: `the patch names line ${e.line}, which isn't there` };
    const found = lines.slice(e.line - 1, e.line - 1 + e.old.length);
    if (found.some((l, i) => l.trim() !== (e.old[i] ?? "").trim()))
      return { declined: `the patch expects other code at line ${e.line}` };
    lines.splice(e.line - 1, e.old.length, ...e.new);
  }
  return { after: lines.join("\n") };
}

export interface PatchCheck {
  passed: boolean;
  /** What abaplint finds with the patch that it doesn't without it. */
  newIssues: AbapIssue[];
  /** Objects whose analysis the patch can change, checked in both states. */
  checked: number;
  reason?: string | undefined;
}

/**
 * Checks a patched file in the target: the state with the object as it ships (`state`), and the same
 * state with the file patched. Passes when abaplint finds nothing new.
 */
export function checkPatch(
  state: readonly WorkspaceFile[],
  key: string,
  file: string,
  after: string,
  opts: CheckOptions,
): PatchCheck {
  let found = false;
  const name = file.toLowerCase();
  const next = state.map((f) => {
    if (f.key !== key || f.name.toLowerCase() !== name) return f;
    found = true;
    return { ...f, content: after };
  });
  if (!found) return { passed: false, newIssues: [], checked: 0, reason: `${file} isn't in the target` };
  const cmp = compareStates(state, next, opts);
  const had = new Set(cmp.before.map((i) => i.fingerprint));
  const newIssues = cmp.after.filter((i) => !had.has(i.fingerprint));
  return {
    passed: newIssues.length === 0,
    newIssues,
    checked: cmp.checked,
    ...(newIssues.length > 0 ? { reason: `abaplint finds ${newIssues.length} new issue(s)` } : {}),
  };
}

/** The workspace file name an object's code is checked under, for a version's main source. */
export function mainFileName(state: readonly WorkspaceFile[], key: string): string | undefined {
  const own = state.filter((f) => f.key === key && f.name.endsWith(".abap"));
  return (own.find((f) => /\.(clas|prog|intf)\.abap$/.test(f.name)) ?? own[0])?.name;
}
