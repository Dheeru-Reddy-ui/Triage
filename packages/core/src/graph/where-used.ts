import type { AbapRef, RefKind } from "../abap/refs";
import { extractFacts } from "../abap/refs";
import { isCodeKey, sourceOf } from "../abap/source";
import { type ActiveMap, type LandscapeIndex, objectName, objectType } from "../model/landscape";
import type { ObjectType, ObjectVersion } from "../model/types";

/**
 * The where-used graph shared by the gate, the planner and the blast radius. An object version
 * references others through its ABAP source, its DDIC definition, a transaction's program, a CDS
 * entity's data sources, a service definition's exposed entities, a service binding's service and
 * an iFlow's calls. Attributes for the last three are `exposes`, `service` and `calls`.
 */

export interface UseSite {
  from: string;
  line?: number | undefined;
  ref: AbapRef;
}

const KIND_OF_TYPE: Partial<Record<ObjectType, RefKind>> = {
  CLAS: "class",
  INTF: "intf",
  FUNC: "function",
  PROG: "program",
  TRAN: "transaction",
  TABL: "table",
  VIEW: "table",
  DDLS: "table",
  SRVD: "service",
  SRVB: "binding",
  MSAG: "msgclass",
};

const CDS_NAME = "([A-Za-z_/][\\w/]*)";
const CDS_PATTERNS: RegExp[] = [
  new RegExp(`\\b(?:from|join)\\s+${CDS_NAME}`, "gi"),
  new RegExp(`\\bassociation\\b[^;{]*?\\bto\\s+(?:(?:exact\\s+)?(?:one|many)\\s+)?${CDS_NAME}`, "gi"),
  new RegExp(`\\bcomposition\\b[^;{]*?\\bof\\s+(?:(?:exact\\s+)?(?:one|many)\\s+)?${CDS_NAME}`, "gi"),
  new RegExp(`\\bprojection\\s+on\\s+${CDS_NAME}`, "gi"),
  new RegExp(`\\bexpose\\s+${CDS_NAME}`, "gi"),
];

/** Data sources a CDS entity or service definition names, with lines. Comments and strings are ignored. */
export function cdsRefs(source: string): AbapRef[] {
  // Blank out comments and string literals, keeping offsets so line numbers stay right.
  const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\n]|'')*'/g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
  const out: AbapRef[] = [];
  const seen = new Set<string>();
  for (const re of CDS_PATTERNS) {
    for (const m of clean.matchAll(re)) {
      const name = m[1]?.toUpperCase();
      if (!name || seen.has(`${name}|${m.index}`)) continue;
      seen.add(`${name}|${m.index}`);
      const line = clean.slice(0, (m.index ?? 0) + m[0].length).split("\n").length;
      out.push({ kind: "table", name, line });
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** References an object version makes: code references plus structural ones. */
export function objectRefs(key: string, ver: ObjectVersion | undefined): AbapRef[] {
  if (!ver || ver.deleted) return [];
  const out: AbapRef[] = [];
  const type = objectType(key);
  if (isCodeKey(key)) {
    const src = sourceOf(ver);
    if (src !== undefined) {
      const facts = extractFacts(src);
      const own = objectName(key).toUpperCase();
      for (const r of facts.refs) {
        if (facts.localNames.has(r.name) && r.name !== own) continue;
        out.push(r);
      }
    }
  }
  if (ver.ddic?.kind === "table") {
    for (const f of ver.ddic.fields)
      if (f.rollname) out.push({ kind: "type", name: f.rollname.toUpperCase(), line: 0 });
  } else if (ver.ddic?.kind === "dataElement" && ver.ddic.domain) {
    out.push({ kind: "type", name: ver.ddic.domain.toUpperCase(), line: 0 });
  } else if (ver.ddic?.kind === "tableType") {
    out.push({ kind: "type", name: ver.ddic.rowType.toUpperCase(), line: 0 });
  }
  const attrs = ver.attrs;
  if (type === "TRAN" && attrs?.program)
    out.push({ kind: "program", name: attrs.program.toUpperCase(), line: 0 });
  if (type === "FUNC") {
    for (const p of attrs?.params ?? [])
      if (p.type) out.push({ kind: "type", name: p.type.toUpperCase(), line: 0 });
  }
  if ((type === "DDLS" || type === "SRVD") && ver.source !== undefined) out.push(...cdsRefs(ver.source));
  if (type === "SRVD")
    for (const e of strings(attrs?.exposes)) out.push({ kind: "table", name: e.toUpperCase(), line: 0 });
  if (type === "SRVB")
    for (const s of strings(attrs?.service)) out.push({ kind: "service", name: s.toUpperCase(), line: 0 });
  if (type === "IFLW") {
    for (const call of strings(attrs?.calls)) {
      const m = /^([A-Z]{4}):(.+)$/.exec(call);
      const kind = m ? KIND_OF_TYPE[m[1] as ObjectType] : undefined;
      if (m?.[2] && kind) out.push({ kind, name: m[2].toUpperCase(), line: 0 });
    }
  }
  return out;
}

/** Where-used in a state: referenced name -> use sites of the objects active in it. */
export function buildWhereUsed(idx: LandscapeIndex, active: ActiveMap): Map<string, UseSite[]> {
  const index = new Map<string, UseSite[]>();
  for (const [key, v] of active) {
    for (const ref of objectRefs(key, idx.version(key, v))) {
      const list = index.get(ref.name) ?? [];
      list.push({ from: key, line: ref.line > 0 ? ref.line : undefined, ref });
      index.set(ref.name, list);
    }
  }
  return index;
}
