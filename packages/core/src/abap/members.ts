import { ABAPParser, MemoryFile } from "@abaplint/core";
import { type ActiveMap, type LandscapeIndex, objectType } from "../model/landscape";
import type { ObjectVersion } from "../model/types";
import { parseAbap, parseCaching } from "./parse";
import type { AbapRef, RefKind } from "./refs";
import { sourceOf } from "./source";

/**
 * What an object version defines: class and interface components, table fields, function module
 * parameters. `open` means the list can't be complete (an SAP superclass, an unparsable source, a
 * CDS view), so a missing name is not proof of a missing member.
 */
export interface Members {
  names: Set<string>;
  superClass?: string | undefined;
  open: boolean;
}

interface ClassInfo {
  name: string;
  superClass?: string | undefined;
  names: Set<string>;
}

const infoCache = new Map<string, ClassInfo[] | undefined>();
const parser = new ABAPParser();

/**
 * A class's main file with an empty implementation: members are declared in the definition, and on
 * real code the implementation is most of the file (ZCL_EXCEL_WORKSHEET has thousands of lines of it).
 * abaplint needs both parts to recognise a global class.
 */
function declarations(source: string): string {
  const m = /^[ \t]*CLASS[ \t]+([^\s.]+)[ \t]+IMPLEMENTATION\b/im.exec(source);
  return m ? `${source.slice(0, m.index)}CLASS ${m[1]} IMPLEMENTATION.\nENDCLASS.\n` : source;
}

function classInfos(full: string): ClassInfo[] | undefined {
  if (infoCache.has(full)) return infoCache.get(full);
  const source = declarations(full);
  let out: ClassInfo[] | undefined;
  try {
    const file = parser.parse([new MemoryFile("zinfo.clas.abap", source)]).output[0];
    const info = file?.getInfo();
    if (info) {
      out = [];
      const defs = [...info.listClassDefinitions(), ...info.listInterfaceDefinitions()];
      for (const d of defs) {
        const names = new Set<string>();
        for (const m of d.methods) names.add(m.name.toUpperCase());
        for (const a of d.attributes) names.add(a.name.toUpperCase());
        for (const c of d.constants) names.add(c.name.toUpperCase());
        for (const a of d.aliases) names.add(a.name.toUpperCase());
        out.push({
          name: d.name.toUpperCase(),
          superClass:
            "superClassName" in d ? (d.superClassName as string | undefined)?.toUpperCase() : undefined,
          names,
        });
      }
      // TYPES and EVENTS declared in definition parts
      let current: ClassInfo | undefined;
      for (const s of parseAbap(source).stmts) {
        const T = s.tokens;
        if (s.kind === "ClassDefinition" || s.kind === "Interface") {
          current = out.find((c) => c.name === T[1]?.upper);
        } else if (s.kind === "EndClass" || s.kind === "EndInterface" || s.kind === "ClassImplementation") {
          current = undefined;
        } else if (
          current &&
          (T[0]?.upper === "TYPES" || T[0]?.upper === "EVENTS" || T[0]?.upper === "CLASS-EVENTS")
        ) {
          const nameTok = T[1]?.upper === "BEGIN" ? T[3] : T[1];
          if (nameTok?.kind === "id") current.names.add(nameTok.upper);
        }
      }
    }
  } catch {
    out = undefined;
  }
  if (!parseCaching()) return out;
  if (infoCache.size > 20_000) infoCache.clear();
  infoCache.set(full, out);
  return out;
}

const SIDES = ["IMPORTING", "EXPORTING", "CHANGING", "TABLES", "EXCEPTIONS"] as const;
const SIDE_KIND: Record<(typeof SIDES)[number], string> = {
  IMPORTING: "importing",
  EXPORTING: "exporting",
  CHANGING: "changing",
  TABLES: "tables",
  EXCEPTIONS: "raising",
};

/** Parameters from a function module's generated *" interface comment block. */
export function paramsFromComment(source: string): Set<string> | undefined {
  const lines = source.split(/\r?\n/).filter((l) => l.startsWith('*"'));
  if (lines.length === 0) return undefined;
  const out = new Set<string>();
  let side: string | undefined;
  for (const l of lines) {
    const body = l.slice(2).replace(/^\*"?/, "").trim();
    const sec = SIDES.find((s) => body.toUpperCase() === s);
    if (sec) {
      side = SIDE_KIND[sec];
      continue;
    }
    const m = /^(?:VALUE|REFERENCE)\(([\w/]+)\)|^([\w/]+)/i.exec(body);
    const name = (m?.[1] ?? m?.[2])?.toUpperCase();
    if (side && name && !/^-+$/.test(name)) out.add(`${side}:${name}`);
  }
  return out;
}

/**
 * Parses a class's or interface's definitions ahead of time (a system's warm-up), so the first plan or
 * review that resolves members doesn't parse hundreds of classes while a server waits.
 */
export function warmMembers(key: string, ver: ObjectVersion | undefined): void {
  const type = objectType(key);
  if ((type !== "CLAS" && type !== "INTF") || !ver || ver.deleted) return;
  const src = sourceOf(ver);
  if (src) classInfos(src);
}

export class MemberResolver {
  private readonly cache = new Map<string, Members | undefined>();

  constructor(
    private readonly idx: LandscapeIndex,
    private readonly active: ActiveMap,
  ) {}

  versionOf(key: string): ObjectVersion | undefined {
    return this.idx.version(key, this.active.get(key));
  }

  members(key: string, depth = 0): Members | undefined {
    if (this.cache.has(key)) return this.cache.get(key);
    const ver = this.versionOf(key);
    let out: Members | undefined;
    if (ver && !ver.deleted) out = this.compute(key, ver, depth);
    this.cache.set(key, out);
    return out;
  }

  private compute(key: string, ver: ObjectVersion, depth: number): Members {
    const type = objectType(key);
    const name = key.slice(5).toUpperCase();
    if (type === "CLAS" || type === "INTF") {
      const src = sourceOf(ver);
      const infos = src ? classInfos(src) : undefined;
      const own = infos?.find((c) => c.name === name);
      if (!own) return { names: new Set(), open: true };
      const names = new Set(own.names);
      let open = false;
      if (own.superClass) {
        const sup = this.members(`CLAS:${own.superClass}`, depth + 1);
        if (!sup || depth > 20) open = true;
        else {
          for (const n of sup.names) names.add(n);
          open = sup.open;
        }
      }
      return { names, superClass: own.superClass, open };
    }
    if (type === "TABL") {
      if (ver.ddic?.kind !== "table") return { names: new Set(), open: true };
      const names = new Set<string>();
      let open = false;
      for (const f of ver.ddic.fields) {
        const fname = f.name.toUpperCase();
        if (fname === ".INCLUDE" || fname === ".APPEND") {
          const inc = f.rollname ? this.members(`TABL:${f.rollname.toUpperCase()}`, depth + 1) : undefined;
          if (!inc || depth > 20) open = true;
          else for (const n of inc.names) names.add(n);
        } else names.add(fname);
      }
      return { names, open };
    }
    if (type === "FUNC") {
      if (ver.attrs?.params) {
        return {
          names: new Set(ver.attrs.params.map((p) => `${p.kind}:${p.name.toUpperCase()}`)),
          open: false,
        };
      }
      const fromComment = sourceOf(ver) ? paramsFromComment(sourceOf(ver) as string) : undefined;
      return fromComment ? { names: fromComment, open: false } : { names: new Set(), open: true };
    }
    if (type === "DTEL" || type === "DOMA" || type === "TTYP") return { names: new Set(), open: false };
    return { names: new Set(), open: true };
  }
}

/** Object keys a reference can resolve to, most specific first. */
export function candidateKeys(kind: RefKind, name: string): string[] {
  const n = name.toUpperCase();
  switch (kind) {
    case "class":
      return [`CLAS:${n}`];
    case "intf":
      return [`INTF:${n}`];
    case "classOrIntf":
      return [`CLAS:${n}`, `INTF:${n}`];
    case "type":
      return [
        `DTEL:${n}`,
        `TABL:${n}`,
        `TTYP:${n}`,
        `DDLS:${n}`,
        `VIEW:${n}`,
        `CLAS:${n}`,
        `INTF:${n}`,
        `DOMA:${n}`,
      ];
    case "table":
      return [`TABL:${n}`, `VIEW:${n}`, `DDLS:${n}`];
    case "function":
      return [`FUNC:${n}`];
    case "program":
    case "include":
      return [`PROG:${n}`];
    case "transaction":
      return [`TRAN:${n}`];
    case "msgclass":
      return [`MSAG:${n}`];
    case "service":
      return [`SRVD:${n}`];
    case "binding":
      return [`SRVB:${n}`];
  }
}

export type Resolution =
  { status: "ok"; key: string } | { status: "missing_object" } | { status: "missing_member"; key: string };

/** Does a reference resolve in a state? Members are only checked when the member list is closed. */
export function resolveRef(ref: AbapRef, active: ActiveMap, members: MemberResolver): Resolution {
  let keys = candidateKeys(ref.kind, ref.name);
  // ztab-field: the owner is a structure (table, view, CDS entity), never a data element.
  if (ref.memberKind === "field") keys = keys.filter((k) => /^(TABL|VIEW|DDLS):/.test(k));
  const key = keys.find((k) => active.has(k));
  if (!key) return { status: "missing_object" };
  if (!ref.member) return { status: "ok", key };
  const m = members.members(key);
  if (!m || m.open) return { status: "ok", key };
  const wanted = ref.memberKind === "param" ? `${ref.paramSide}:${ref.member}` : ref.member;
  return m.names.has(wanted) ? { status: "ok", key } : { status: "missing_member", key };
}
