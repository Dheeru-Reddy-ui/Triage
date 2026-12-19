import { type AbapRef, extractFacts, type RefKind } from "../abap/refs";
import type { ObjectVersion } from "../model/types";
import {
  type CleanCoreCatalog,
  type CleanCoreLevel,
  type CrState,
  entryLevel,
  type LevelReason,
  levelCounts,
  worst,
} from "./levels";

/**
 * The clean-core advisor (plan P10): which SAP objects an object's code uses, and the level of each
 * use. It reads every ABAP file of the object except its unit tests, which ATC leaves out too.
 */

export interface CleanCoreUse {
  /** The name the code uses, upper case. */
  name: string;
  /** The repository's object for that name, or the likeliest kind of object when it isn't listed. */
  object: string;
  kind: RefKind;
  /** The file and line of the first use (line 0: a use from metadata, not code). */
  file?: string | undefined;
  line: number;
  /** How many places in the object use it. */
  count: number;
  write?: true | undefined;
  level: CleanCoreLevel;
  state: CrState | "unknown";
  reason: LevelReason;
  successors: string[];
  successorConcept?: string | undefined;
}

export interface ObjectCleanCore {
  key: string;
  v?: number | undefined;
  /** Written in ABAP for Cloud Development: only released APIs are allowed. */
  cloud: boolean;
  /** The worst level of its uses; null when the object uses no SAP object. */
  level: CleanCoreLevel | null;
  uses: CleanCoreUse[];
}

export interface AdvisorOptions {
  catalog: CleanCoreCatalog;
  /** The customer namespace: names in it are the customer's own objects, not SAP's. */
  customer: RegExp;
}

/** Repository object types a reference of each kind can name, in the order they're tried. */
const CANDIDATES: Partial<Record<RefKind, readonly string[]>> = {
  class: ["CLAS"],
  intf: ["INTF"],
  classOrIntf: ["CLAS", "INTF"],
  function: ["FUNC"],
  table: ["TABL", "DDLS"],
  type: ["DTEL", "TABL", "TTYP", "DDLS", "DOMA", "CLAS", "INTF"],
  program: ["PROG"],
  include: ["PROG"],
  transaction: ["TRAN"],
  msgclass: ["MSAG"],
};

/**
 * Names that are part of the language rather than objects: built-in and generic types, system
 * fields, and the type pool ABAP every ABAP Cloud program may use.
 */
const LANGUAGE = new Set([
  ..."C D F I N P T X".split(" "),
  ..."STRING XSTRING INT1 INT2 INT4 INT8 DECFLOAT16 DECFLOAT34 UTCLONG DATN TIMN".split(" "),
  ..."ANY DATA OBJECT SIMPLE CLIKE CSEQUENCE XSEQUENCE NUMERIC TABLE INDEX HASHED SORTED STANDARD".split(" "),
  ..."SY SYST SPACE ME SCREEN TEXT ABAP".split(" "),
]);
const ABAP_TYPE_POOL = /^ABAP_[A-Z0-9_]+$/;

/** Words the syntactic reader can take for a type name in some statements; no object is named so. */
const KEYWORDS = new Set(
  (
    "TYPE TYPES REF TO LINE OF RANGE LENGTH DECIMALS VALUE DEFAULT OPTIONAL IMPORTING EXPORTING " +
    "CHANGING RETURNING RAISING EXCEPTIONS RESUMABLE IS INITIAL BEGIN END COMPONENTS WITH KEY UNIQUE " +
    "NON EMPTY DEFAULT READ-ONLY BOXED STRUCTURE LIKE INCLUDE AS NEW CAST CONV VALUE CORRESPONDING " +
    "FOR IN WHERE AND OR NOT"
  ).split(" "),
);

/** Local classes, interfaces and types by the usual naming, defined in another include of the program. */
const LOCAL_NAMING = /^(LCL|LIF|LTC|LTD|LTH|LCX|TY|TT|LTY|GTY|LTT)_/;
const IDENTIFIER = /^(\/[A-Z0-9_]+\/)?[A-Z_][A-Z0-9_]*$/;

/** The code an object's checks read: every .abap file except unit tests, main file first. */
export function codeFiles(ver: ObjectVersion | undefined): Array<[file: string, source: string]> {
  if (!ver || ver.deleted) return [];
  if (ver.source !== undefined) return [["", ver.source]];
  if (!ver.files) return [];
  const names = Object.keys(ver.files)
    .filter((n) => n.endsWith(".abap") && !n.endsWith(".testclasses.abap"))
    .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  return names.map((n) => [n, ver.files?.[n] as string]);
}

function rank(file: string): number {
  return /\.(clas|prog|intf)\.abap$/.test(file) ? 0 : 1;
}

/** The repository entry a reference names, trying each type it could be. */
function resolve(
  catalog: CleanCoreCatalog,
  ref: Pick<AbapRef, "kind" | "name">,
): { object: string; entry: ReturnType<CleanCoreCatalog["get"]> } {
  const types = CANDIDATES[ref.kind] ?? [];
  for (const t of types) {
    const entry = catalog.get(`${t}:${ref.name}`);
    if (entry) return { object: `${t}:${ref.name}`, entry };
  }
  return { object: `${types[0] ?? "UNKN"}:${ref.name}`, entry: undefined };
}

const KIND_RANK: Partial<Record<RefKind, number>> = { class: 0, intf: 0, function: 0, table: 1, type: 3 };

export function objectCleanCore(
  key: string,
  ver: ObjectVersion | undefined,
  o: AdvisorOptions,
): ObjectCleanCore {
  const cloud = ver?.attrs?.languageVersion === "cloud";
  const files = codeFiles(ver);
  const facts = files.map(([file, src]) => ({ file, facts: extractFacts(src) }));
  const local = new Set<string>();
  for (const f of facts) for (const n of f.facts.localNames) local.add(n);
  const uses = new Map<string, CleanCoreUse>();
  for (const { file, facts: fx } of facts) {
    for (const r of fx.refs) {
      // A column names its table, which the statement's own reference counts already.
      if (!CANDIDATES[r.kind] || (r.kind === "table" && r.member)) continue;
      const name = r.name.toUpperCase();
      if (!name || local.has(name) || o.customer.test(name) || !IDENTIFIER.test(name)) continue;
      if (LANGUAGE.has(name) || KEYWORDS.has(name) || ABAP_TYPE_POOL.test(name) || LOCAL_NAMING.test(name))
        continue;
      const { object, entry } = resolve(o.catalog, { kind: r.kind, name });
      const write = r.write === true;
      const id = `${object}|${write ? "w" : "r"}`;
      const seen = uses.get(id);
      if (seen) {
        seen.count++;
        if ((KIND_RANK[r.kind] ?? 2) < (KIND_RANK[seen.kind] ?? 2)) seen.kind = r.kind;
        continue;
      }
      let { level, state, reason } = entryLevel(entry);
      if (write) {
        level = "D";
        reason = "writes_sap_table";
      } else if (cloud && level !== "A") {
        level = "D";
        reason = "not_released_in_cloud";
      }
      uses.set(id, {
        name,
        object,
        kind: r.kind,
        ...(file ? { file } : {}),
        line: r.line,
        count: 1,
        ...(write ? { write: true as const } : {}),
        level,
        state,
        reason,
        successors: entry?.successors.map((s) => s.key) ?? [],
        ...(entry?.successorConcept ? { successorConcept: entry.successorConcept } : {}),
      });
    }
  }
  const list = [...uses.values()].sort(
    (a, b) => (a.level < b.level ? 1 : a.level > b.level ? -1 : 0) || a.line - b.line || cmp(a.name, b.name),
  );
  return {
    key,
    ...(ver ? { v: ver.v } : {}),
    cloud,
    level: worst(list.map((u) => u.level)) ?? null,
    uses: list,
  };
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A use's identity across versions of one object: what it uses, and whether it writes. */
export function useId(u: Pick<CleanCoreUse, "object" | "write">): string {
  return `${u.object}|${u.write ? "w" : "r"}`;
}

/** The uses a new version adds to the one before it. */
export function introducedUses(before: ObjectCleanCore | undefined, after: ObjectCleanCore): CleanCoreUse[] {
  const had = new Set((before?.uses ?? []).map(useId));
  // An object that becomes ABAP Cloud makes every earlier non-released use new as well.
  const becameCloud = after.cloud && before !== undefined && !before.cloud;
  return after.uses.filter(
    (u) => !had.has(useId(u)) || (becameCloud && u.reason === "not_released_in_cloud"),
  );
}

export interface Rollup {
  /** The worst level of the objects; null when none uses an SAP object. */
  level: CleanCoreLevel | null;
  /** Objects at each level. */
  counts: Record<CleanCoreLevel, number>;
  objects: number;
  /** Objects that use no SAP object. */
  none: number;
}

export function rollup(objects: Iterable<{ level: CleanCoreLevel | null }>): Rollup {
  const counts = levelCounts();
  let n = 0;
  let none = 0;
  for (const o of objects) {
    n++;
    if (o.level) counts[o.level]++;
    else none++;
  }
  const level = (["D", "C", "B", "A"] as const).find((l) => counts[l] > 0) ?? null;
  return { level, counts, objects: n, none };
}
