import {
  type Contract,
  type ContractChange,
  contractDecision,
  contractFromEdmx,
  contractsFromCds,
  diffContract,
} from "@triage/core";
import { parseCds, parseEdmx } from "@triage/ingest";
import {
  type CaseKind,
  type CaseResult,
  type Expected,
  I_PER_OPERATOR,
  placeMatches,
  sample,
  splice,
} from "./cases";
import type { CapSource } from "./sources";

/**
 * Contract mutations (plan P11's done-when): edits to the real EDMX and CDS sources, run through the
 * whole path a review takes (parse, normalize, diff). Every breaking edit (a removed property,
 * navigation, entity set or operation, a narrowed or changed type, a changed key, a property made
 * required) must block; risky edits must warn; harmless ones (additions, wider fields, comments,
 * annotations, order, layout) must pass.
 */

export interface ContractUnit {
  source: string;
  kind: "edmx" | "cds";
  label: string;
  files: Map<string, string>;
}

interface Candidate {
  op: string;
  kind: CaseKind;
  site: string;
  expected: Expected;
  files: () => Map<string, string>;
}

export function contractUnits(cap: readonly CapSource[]): ContractUnit[] {
  const out: ContractUnit[] = [];
  for (const s of cap) {
    const cds = new Map([...s.files].filter(([p]) => p.endsWith(".cds")));
    if (cds.size > 0) out.push({ source: s.source, kind: "cds", label: `${s.source} CDS`, files: cds });
    for (const [p, t] of s.files)
      if (p.endsWith(".edmx"))
        out.push({ source: s.source, kind: "edmx", label: `${s.source}/${p}`, files: new Map([[p, t]]) });
  }
  return out;
}

export function contractsOf(unit: ContractUnit, files: Map<string, string>): Map<string, Contract> {
  if (unit.kind === "edmx") {
    const c = contractFromEdmx(parseEdmx([...files.values()][0] ?? ""));
    return new Map([[c.service, c]]);
  }
  const models = [...files].filter(([p]) => p.endsWith(".cds")).map(([, t]) => parseCds(t));
  return new Map(contractsFromCds(models).map((c) => [c.service, c]));
}

const empty = (service: string): Contract => ({ service, entitySets: [], operations: [] });

/** Every service's changes, with the service in each path: `TravelService:Travel.Description`. */
export function diffServices(before: Map<string, Contract>, after: Map<string, Contract>): ContractChange[] {
  const out: ContractChange[] = [];
  for (const [name, b] of before)
    for (const c of diffContract(b, after.get(name) ?? empty(name)))
      out.push({ ...c, path: `${name}:${c.path}` });
  for (const [name, a] of after)
    if (!before.has(name))
      for (const c of diffContract(empty(name), a)) out.push({ ...c, path: `${name}:${c.path}` });
  return out;
}

// ---------------------------------------------------------------- EDMX

interface XmlEl {
  start: number;
  end: number;
  text: string;
  attrs: Record<string, string>;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function attrsOf(el: string): Record<string, string> {
  const open = el.slice(0, el.indexOf(">") + 1);
  const out: Record<string, string> = {};
  for (const m of open.matchAll(/([\w:.-]+)="([^"]*)"/g)) out[m[1] as string] = m[2] as string;
  return out;
}

/** Elements named `name` between two offsets: `<name …/>` or `<name …>…</name>`, not nested. */
function elementsIn(xml: string, name: string, from = 0, to = xml.length): XmlEl[] {
  const re = new RegExp(`<${name}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${name}>)`, "g");
  const out: XmlEl[] = [];
  for (const m of xml.slice(from, to).matchAll(re)) {
    const start = from + (m.index as number);
    out.push({ start, end: start + m[0].length, text: m[0], attrs: attrsOf(m[0]) });
  }
  return out;
}

function setAttr(el: string, name: string, value: string): string {
  const re = new RegExp(`(\\s${escapeRe(name)}=")[^"]*(")`);
  return re.test(el) ? el.replace(re, `$1${value}$2`) : el.replace(/^<([\w:]+)/, `<$1 ${name}="${value}"`);
}
const dropAttr = (el: string, name: string) => el.replace(new RegExp(`\\s${escapeRe(name)}="[^"]*"`), "");

const NEW_PROPERTY = '<Property Name="ZZ1_TriageNote" Type="Edm.String" MaxLength="40" sap:label="Note"/>';
const NEW_REQUIRED =
  '<Property Name="ZZ1_TriageCode" Type="Edm.String" Nullable="false" MaxLength="4" sap:label="Code"/>';

function edmxCandidates(unit: ContractUnit, service: string): Candidate[] {
  const [path, xml] = [...unit.files][0] as [string, string];
  const out: Candidate[] = [];
  const at = (set: string, name?: string) => `${service}:${set}${name === undefined ? "" : `.${name}`}`;
  const add = (op: string, kind: CaseKind, site: string, expected: Expected, text: () => string) =>
    out.push({ op: `edmx.${op}`, kind, site, expected, files: () => new Map([[path, text()]]) });
  const pass: Expected = { decision: "PASS", rules: [] };

  const sets = elementsIn(xml, "EntitySet");
  const setOf = new Map<string, string>();
  for (const s of sets) {
    const type = (s.attrs.EntityType ?? "").split(".").pop() ?? "";
    if (!setOf.has(type)) setOf.set(type, s.attrs.Name ?? "");
  }
  for (const t of elementsIn(xml, "EntityType")) {
    const set = setOf.get(t.attrs.Name ?? "");
    if (!set) continue;
    const keyBlock = elementsIn(xml, "Key", t.start, t.end)[0];
    const keyRefs = keyBlock ? elementsIn(xml, "PropertyRef", keyBlock.start, keyBlock.end) : [];
    const keys = new Set(keyRefs.map((k) => k.attrs.Name ?? ""));
    const props = elementsIn(xml, "Property", t.start, t.end);
    const navs = elementsIn(xml, "NavigationProperty", t.start, t.end);
    const plain = props.filter((p) => !keys.has(p.attrs.Name ?? ""));
    const edit = (p: XmlEl, text: string) => () => splice(xml, p.start, p.end, text);

    for (const p of plain) {
      const name = p.attrs.Name ?? "";
      const site = `${set}.${name}`;
      const ref = at(set, name);
      add(
        "remove_property",
        "breaking",
        site,
        { decision: "BLOCK", rules: ["property_removed"], ref },
        edit(p, ""),
      );
      add(
        "rename_property",
        "breaking",
        site,
        { decision: "BLOCK", rules: ["property_removed"], ref },
        edit(p, setAttr(p.text, "Name", `${name}_Renamed`)),
      );
      const type = p.attrs.Type ?? "";
      const retyped =
        type === "Edm.String"
          ? setAttr(dropAttr(p.text, "MaxLength"), "Type", "Edm.Int32")
          : setAttr(p.text, "Type", "Edm.String");
      add(
        "retype_property",
        "breaking",
        site,
        { decision: "BLOCK", rules: ["type_changed"], ref },
        edit(p, retyped),
      );
      const len = Number(p.attrs.MaxLength);
      if (Number.isInteger(len) && len >= 2) {
        add(
          "narrow_max_length",
          "breaking",
          site,
          { decision: "BLOCK", rules: ["type_narrowed"], ref },
          edit(p, setAttr(p.text, "MaxLength", String(Math.floor(len / 2)))),
        );
        add(
          "widen_max_length",
          "harmless",
          site,
          pass,
          edit(p, setAttr(p.text, "MaxLength", String(len * 2))),
        );
      }
      const precision = Number(p.attrs.Precision);
      const scale = Number(p.attrs.Scale ?? 0);
      if (Number.isInteger(precision) && precision >= 2) {
        let text = setAttr(p.text, "Precision", String(precision - 1));
        if (p.attrs.Scale !== undefined && scale > precision - 1)
          text = setAttr(text, "Scale", String(precision - 1));
        add(
          "narrow_precision",
          "breaking",
          site,
          { decision: "BLOCK", rules: ["type_narrowed"], ref },
          edit(p, text),
        );
      }
      if (
        p.attrs.Type === "Edm.Decimal" &&
        p.attrs.Scale !== undefined &&
        Number.isInteger(scale) &&
        scale < precision
      )
        add(
          "reduce_integer_digits",
          "breaking",
          site,
          { decision: "BLOCK", rules: ["type_narrowed"], ref },
          edit(p, setAttr(p.text, "Scale", String(scale + 1))),
        );
      if (p.attrs.Scale !== undefined && Number.isInteger(scale) && scale >= 1)
        add(
          "narrow_scale",
          "breaking",
          site,
          { decision: "BLOCK", rules: ["type_narrowed"], ref },
          edit(p, setAttr(p.text, "Scale", String(scale - 1))),
        );
      if (p.attrs.Nullable !== "false")
        add(
          "make_required",
          "breaking",
          site,
          { decision: "BLOCK", rules: ["nullability_narrowed"], ref },
          edit(p, setAttr(p.text, "Nullable", "false")),
        );
      else
        add(
          "make_nullable",
          "risky",
          site,
          { decision: "WARN", rules: ["nullability_widened"], ref },
          edit(p, dropAttr(p.text, "Nullable")),
        );
      const label = p.attrs["sap:label"];
      if (label !== undefined)
        add("relabel", "harmless", site, pass, edit(p, setAttr(p.text, "sap:label", `${label} (reviewed)`)));
    }
    for (let i = 0; i + 1 < props.length; i++) {
      const a = props[i] as XmlEl;
      const b = props[i + 1] as XmlEl;
      if (keys.has(a.attrs.Name ?? "") || keys.has(b.attrs.Name ?? "")) continue;
      const gap = xml.slice(a.end, b.start);
      if (gap.trim() !== "") continue;
      add("reorder_properties", "harmless", `${set}.${a.attrs.Name} and ${b.attrs.Name}`, pass, () =>
        splice(xml, a.start, b.end, b.text + gap + a.text),
      );
    }
    if (keyRefs.length >= 2)
      for (const k of keyRefs)
        add(
          "drop_key_property",
          "breaking",
          `${set} key ${k.attrs.Name}`,
          { decision: "BLOCK", rules: ["key_changed"], ref: at(set) },
          () => splice(xml, k.start, k.end),
        );
    if (keyBlock) {
      const closeKey = keyBlock.end - "</Key>".length;
      for (const p of plain)
        add(
          "add_key_property",
          "breaking",
          `${set} key + ${p.attrs.Name}`,
          { decision: "BLOCK", rules: ["key_changed"], ref: at(set) },
          () => splice(xml, closeKey, closeKey, `<PropertyRef Name="${p.attrs.Name}"/>`),
        );
    }
    for (const n of navs)
      add(
        "remove_navigation",
        "breaking",
        `${set}.${n.attrs.Name}`,
        { decision: "BLOCK", rules: ["navigation_removed"], ref: at(set, n.attrs.Name) },
        () => splice(xml, n.start, n.end),
      );
    const insertAt = navs[0]?.start ?? t.end - "</EntityType>".length;
    add("add_property", "harmless", set, pass, () =>
      splice(xml, insertAt, insertAt, `${NEW_PROPERTY}\n    `),
    );
    add(
      "add_required_property",
      "risky",
      set,
      { decision: "WARN", rules: ["required_property_added"], ref: at(set, "ZZ1_TriageCode") },
      () => splice(xml, insertAt, insertAt, `${NEW_REQUIRED}\n    `),
    );
    add("reindent", "harmless", set, pass, () =>
      splice(xml, t.start, t.end, t.text.replace(/\n([ \t]*)/g, "\n\t$1")),
    );
  }
  for (const s of sets) {
    const name = s.attrs.Name ?? "";
    add(
      "remove_entity_set",
      "breaking",
      name,
      { decision: "BLOCK", rules: ["entity_set_removed"], ref: at(name) },
      () => splice(xml, s.start, s.end),
    );
    add("add_entity_set", "harmless", name, pass, () =>
      splice(
        xml,
        s.end,
        s.end,
        `\n    <EntitySet Name="ZZ_${name}Copy" EntityType="${s.attrs.EntityType}" sap:content-version="1"/>`,
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------- CDS

/** The brace closing the one at `open`, past comments and strings; -1 when there is none. */
export function closeOf(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "'") {
      i = src.indexOf("'", i + 1);
      if (i < 0) return -1;
    } else if (c === "/" && src[i + 1] === "/") {
      i = src.indexOf("\n", i);
      if (i < 0) return -1;
    } else if (c === "/" && src[i + 1] === "*") {
      i = src.indexOf("*/", i + 2);
      if (i < 0) return -1;
      i++;
    } else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

interface CdsLine {
  file: string;
  /** Offsets of the line, with its line break. */
  start: number;
  end: number;
  text: string;
}

interface CdsElement extends CdsLine {
  entity: string;
  name: string;
  key: boolean;
  type: string;
  indent: string;
}

/** Elements declared on one line (`name : Type …;`) in the entities of every file, by entity. */
export function cdsElements(files: Map<string, string>): Map<string, CdsElement[]> {
  const out = new Map<string, CdsElement[]>();
  for (const [file, src] of files)
    for (const m of src.matchAll(/\bentity\s+(\w+)\s*(?::\s*[\w.]+(?:\s*,\s*[\w.]+)*)?\s*\{/g)) {
      const open = (m.index as number) + m[0].length - 1;
      const close = closeOf(src, open);
      if (close < 0) continue;
      const list: CdsElement[] = [];
      let depth = 0;
      for (let start = src.indexOf("\n", open) + 1; start > 0 && start < close; ) {
        const nl = src.indexOf("\n", start);
        const end = nl < 0 ? src.length : nl + 1;
        const text = src.slice(start, Math.min(end, close));
        if (depth === 0 && !/[{}]/.test(text)) {
          const e = /^([ \t]*)(key\s+)?(\w+)\s*:\s*([^;]+?)\s*;\s*(\/\/.*)?\r?\n?$/.exec(text);
          if (e)
            list.push({
              file,
              start,
              end: Math.min(end, close),
              text,
              entity: m[1] as string,
              name: e[3] as string,
              key: e[2] !== undefined,
              type: e[4] as string,
              indent: e[1] as string,
            });
        }
        depth += (text.match(/\{/g)?.length ?? 0) - (text.match(/\}/g)?.length ?? 0);
        start = end;
      }
      if (list.length > 0) out.set(m[1] as string, [...(out.get(m[1] as string) ?? []), ...list]);
    }
  return out;
}

interface CdsColumn extends CdsLine {
  element: string;
  exposed: string;
  alias: boolean;
}

interface CdsAction extends CdsLine {
  name: string;
  params: string;
  returns?: string | undefined;
}

export interface CdsProjection {
  file: string;
  service: string;
  set: string;
  entity: string;
  /** `all`, or the element each column exposes and under which name. */
  columns: "all" | Map<string, string>;
  excluded: Set<string>;
  columnLines: CdsColumn[];
  actions: CdsAction[];
  /** The `actions {` brace, when there is a block. */
  actionsOpen?: number | undefined;
  /** The statement, with the annotations before it. */
  start: number;
  end: number;
}

function linesIn(src: string, from: number, to: number): Array<{ start: number; end: number; text: string }> {
  const out: Array<{ start: number; end: number; text: string }> = [];
  let start = src.lastIndexOf("\n", from) + 1;
  while (start < to) {
    const nl = src.indexOf("\n", start);
    const end = nl < 0 ? src.length : nl + 1;
    out.push({ start, end, text: src.slice(start, end) });
    start = end;
  }
  return out;
}

/** Where the statement at `at` starts: back over the annotation lines and comments before it. */
function statementStart(src: string, at: number, floor: number): number {
  let pos = src.lastIndexOf("\n", at - 1) + 1;
  let depth = 0;
  // Where a bracket group read backwards began: if it opens with no `@`, it was a statement, not an annotation.
  let rollback = -1;
  while (pos > floor) {
    const prevStart = src.lastIndexOf("\n", pos - 2) + 1;
    const raw = src.slice(prevStart, pos).trim();
    const line = raw.replace(/\/\/.*$/, "").trim();
    const opens = line.match(/[([{]/g)?.length ?? 0;
    const closes = line.match(/[)\]}]/g)?.length ?? 0;
    if (depth > 0) {
      depth = Math.max(0, depth + closes - opens);
      if (depth === 0 && !line.startsWith("@")) return rollback;
      pos = prevStart;
      continue;
    }
    if (raw.startsWith("//") || line.startsWith("@")) {
      pos = prevStart;
      continue;
    }
    // A line ending a bracket group: an annotation's last line, unless the previous statement ends here.
    if (line !== "" && !line.endsWith(";") && closes > opens) {
      rollback = pos;
      depth = closes - opens;
      pos = prevStart;
      continue;
    }
    break;
  }
  return depth > 0 && rollback >= 0 ? rollback : pos;
}

const skipSpace = (src: string, i: number) => {
  while (i < src.length && /\s/.test(src[i] as string)) i++;
  return i;
};

/** The projections in each service (`entity S as projection on db.E …`), read without the CDS parser. */
/** A select list's columns: split on commas outside brackets and strings, without comments and annotations. */
export function columnPieces(list: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i] as string;
    if (c === "'") {
      const j = list.indexOf("'", i + 1);
      const k = j < 0 ? list.length - 1 : j;
      cur += list.slice(i, k + 1);
      i = k;
    } else if (c === "/" && list[i + 1] === "/") {
      const j = list.indexOf("\n", i);
      i = j < 0 ? list.length : j - 1;
    } else if (c === "/" && list[i + 1] === "*") {
      const j = list.indexOf("*/", i + 2);
      i = j < 0 ? list.length : j + 1;
      cur += " ";
    } else if (c === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else {
      if ("([{".includes(c)) depth++;
      if (")]}".includes(c)) depth = Math.max(0, depth - 1);
      cur += c;
    }
  }
  out.push(cur);
  const ANNOTATION = /^@[\w.#]+(?:\s*:\s*(?:'[^']*'|\{[^}]*\}|\[[^\]]*\]|[\w.#-]+))?\s*/;
  return out
    .map((p) => {
      let t = p.replace(/\s+/g, " ").trim();
      for (let m = ANNOTATION.exec(t); m; m = ANNOTATION.exec(t)) t = t.slice(m[0].length);
      return t;
    })
    .filter((p) => p !== "");
}

/** A plain column (`Name`, `key ID`) or an alias (`Email as Mail`): element, exposed name, aliased. */
function columnOf(piece: string): [string, string, boolean] | undefined {
  const plain = /^(?:key )?(\w+)$/.exec(piece);
  if (plain) return [plain[1] as string, plain[1] as string, false];
  const alias = /^(?:key )?(\w+) as (\w+)$/.exec(piece);
  return alias ? [alias[1] as string, alias[2] as string, true] : undefined;
}

export function cdsProjections(files: Map<string, string>): CdsProjection[] {
  const out: CdsProjection[] = [];
  for (const [file, src] of files)
    for (const sm of src.matchAll(/\bservice\s+(\w+)\b[^{;]*\{/g)) {
      const open = (sm.index as number) + sm[0].length - 1;
      const close = closeOf(src, open);
      if (close < 0) continue;
      const body = src.slice(0, close);
      const re = /\bentity\s+(\w+)\s+as\s+projection\s+on\s+([\w.]+)/g;
      re.lastIndex = open;
      for (let pm = re.exec(body); pm; pm = re.exec(body)) {
        let i = skipSpace(src, pm.index + pm[0].length);
        let columns: "all" | Map<string, string> = "all";
        const columnLines: CdsColumn[] = [];
        const excluded = new Set<string>();
        const actions: CdsAction[] = [];
        let actionsOpen: number | undefined;
        if (src[i] === "{") {
          const end = closeOf(src, i);
          const map = new Map<string, string>();
          let star = false;
          // What the list exposes, read as a whole: `{ ID, Name }` on one line counts too.
          for (const piece of columnPieces(src.slice(i + 1, end))) {
            if (piece === "*") star = true;
            const c = columnOf(piece);
            if (c) map.set(c[0], c[1]);
          }
          // The lines that hold one column each: the operators edit those.
          for (const l of linesIn(src, i + 1, end)) {
            const t = l.text.replace(/\/\/.*$/, "").trim();
            if (l.start <= i || t === "" || t.startsWith("@")) continue;
            const one = columnPieces(t);
            const c = one.length === 1 ? columnOf(one[0] as string) : undefined;
            if (!c) continue;
            columnLines.push({
              file,
              start: l.start,
              end: l.end,
              text: l.text,
              element: c[0],
              exposed: c[1],
              alias: c[2],
            });
          }
          columns = star ? "all" : map;
          i = skipSpace(src, end + 1);
        }
        if (src.startsWith("excluding", i)) {
          const o = src.indexOf("{", i);
          const e = closeOf(src, o);
          for (const n of src.slice(o + 1, e).split(",")) if (n.trim()) excluded.add(n.trim());
          i = skipSpace(src, e + 1);
        }
        if (src.startsWith("actions", i)) {
          const o = src.indexOf("{", i);
          const e = closeOf(src, o);
          actionsOpen = o;
          for (const l of linesIn(src, o + 1, e)) {
            const a = /^\s*action\s+(\w+)\s*\(([^)]*)\)\s*(?:returns\s+([\w.]+))?\s*;\s*\r?\n?$/.exec(l.text);
            if (a && l.start > o)
              actions.push({
                file,
                ...l,
                name: a[1] as string,
                params: (a[2] as string).trim(),
                returns: a[3],
              });
          }
          i = skipSpace(src, e + 1);
        }
        const semi = src.indexOf(";", i);
        const nl = src.indexOf("\n", semi);
        out.push({
          file,
          service: sm[1] as string,
          set: pm[1] as string,
          entity: (pm[2] as string).split(".").pop() as string,
          columns,
          excluded,
          columnLines,
          actions,
          actionsOpen,
          start: statementStart(src, pm.index, open + 1),
          end: nl < 0 ? src.length : nl + 1,
        });
        re.lastIndex = Math.max(re.lastIndex, semi + 1);
      }
    }
  return out;
}

const BUILTIN =
  /^(String|LargeString|Decimal|Integer|Int16|Int32|Int64|UInt8|Double|Date|DateTime|Time|Timestamp|Boolean|UUID)\b(\s*\(\s*\d+\s*(?:,\s*\d+\s*)?\))?/;

function retypeOf(base: string): string | undefined {
  if (base === "Integer" || base === "Int16" || base === "Int32" || base === "Int64") return "String(10)";
  if (base === "String" || base === "LargeString") return "Integer";
  if (base === "Date") return "DateTime";
  if (base === "DateTime" || base === "Timestamp") return "Date";
  if (base === "Decimal" || base === "Double") return "Integer";
  if (base === "Boolean") return "String(1)";
  if (base === "UUID") return "String(36)";
  return undefined;
}

function cdsCandidates(unit: ContractUnit): Candidate[] {
  const out: Candidate[] = [];
  const files = unit.files;
  const pass: Expected = { decision: "PASS", rules: [] };
  const withLine = (line: CdsLine, text: string) => () => {
    const next = new Map(files);
    next.set(line.file, splice(files.get(line.file) as string, line.start, line.end, text));
    return next;
  };
  const add = (op: string, kind: CaseKind, site: string, expected: Expected, f: () => Map<string, string>) =>
    out.push({ op: `cds.${op}`, kind, site, expected, files: f });

  const elements = cdsElements(files);
  const projections = cdsProjections(files);
  for (const p of projections) {
    const at = (name?: string) => `${p.service}:${p.set}${name === undefined ? "" : `.${name}`}`;
    const list = elements.get(p.entity) ?? [];
    const exposedAs = (e: CdsElement) =>
      p.columns === "all" ? (p.excluded.has(e.name) ? undefined : e.name) : p.columns.get(e.name);
    for (const e of list) {
      const name = exposedAs(e);
      if (name === undefined) continue;
      const site = `${p.entity}.${e.name} (${p.service}.${p.set})`;
      const ref = at(name);
      const nl = e.text.endsWith("\n") ? (e.text.endsWith("\r\n") ? "\r\n" : "\n") : "";
      const body = e.text.slice(0, e.text.length - nl.length);
      const assoc = /^(Association|Composition)\b/.test(e.type);
      if (!e.key)
        add(
          "remove_element",
          "breaking",
          site,
          {
            decision: "BLOCK",
            rules: assoc
              ? ["navigation_removed", "property_removed"]
              : BUILTIN.test(e.type)
                ? ["property_removed", "type_changed"]
                : // A type of the model's own (`Currency`) may be an association: this reading doesn't resolve it.
                  ["property_removed", "type_changed", "navigation_removed"],
            ref,
          },
          withLine(e, ""),
        );
      const b = BUILTIN.exec(e.type);
      // The type after the colon: `BookingDate : Date` holds "Date" in its name too.
      const typeAt = body.indexOf(e.type, body.indexOf(":"));
      const retype = (t: string) =>
        body.slice(0, typeAt) + t + body.slice(typeAt + (b?.[0].length ?? 0)) + nl;
      if (b) {
        const base = b[1] as string;
        const args = (b[2] ?? "")
          .replace(/[()\s]/g, "")
          .split(",")
          .filter(Boolean)
          .map(Number);
        if (base === "String" && args.length === 1 && (args[0] as number) >= 2) {
          const n = args[0] as number;
          add(
            "narrow_string",
            "breaking",
            site,
            { decision: "BLOCK", rules: ["type_narrowed"], ref },
            withLine(e, retype(`String(${Math.floor(n / 2)})`)),
          );
          add("widen_string", "harmless", site, pass, withLine(e, retype(`String(${n * 2})`)));
        }
        if (base === "Decimal" && args.length >= 1 && (args[0] as number) >= 3) {
          const [pr, sc = 0] = args as [number, number?];
          if (args.length === 2 && sc < pr)
            add(
              "reduce_integer_digits",
              "breaking",
              site,
              { decision: "BLOCK", rules: ["type_narrowed"], ref },
              withLine(e, retype(`Decimal(${pr},${sc + 1})`)),
            );
          add(
            "narrow_decimal",
            "breaking",
            site,
            { decision: "BLOCK", rules: ["type_narrowed"], ref },
            withLine(e, retype(`Decimal(${pr - 1},${Math.min(sc, pr - 1)})`)),
          );
          add("widen_decimal", "harmless", site, pass, withLine(e, retype(`Decimal(${pr + 2},${sc})`)));
        }
        const other = retypeOf(base);
        if (other && !e.key)
          add(
            "retype",
            "breaking",
            site,
            { decision: "BLOCK", rules: ["type_changed"], ref },
            withLine(e, retype(other)),
          );
        if (!e.key && !/\bnot\s+null\b/.test(e.type))
          add(
            "make_required",
            "breaking",
            site,
            { decision: "BLOCK", rules: ["nullability_narrowed"], ref },
            withLine(e, retype(`${b[0]} not null`)),
          );
        if (!e.key)
          add(
            "add_key",
            "breaking",
            site,
            { decision: "BLOCK", rules: ["key_changed"], ref: at() },
            withLine(e, `${e.indent}key ${body.slice(e.indent.length)}${nl}`),
          );
      }
      if (e.key)
        add(
          "drop_key",
          "breaking",
          site,
          { decision: "BLOCK", rules: ["key_changed"], ref: at() },
          withLine(e, body.replace(/\bkey\s+/, "") + nl),
        );
      add(
        "comment",
        "harmless",
        site,
        pass,
        withLine(e, `${e.indent}// reviewed by the release gate\n${e.text}`),
      );
      add("annotate", "harmless", site, pass, withLine(e, `${e.indent}@title: 'Reviewed'\n${e.text}`));
      if (/^[ \t]*(key\s+)?\w+\s{2,}:/.test(body))
        add(
          "reformat",
          "harmless",
          site,
          pass,
          withLine(e, body.replace(/^([ \t]*(?:key\s+)?\w+)\s{2,}:/, "$1 :") + nl),
        );
    }
    // Entity level, for entities whose every element the service exposes.
    if (p.columns === "all" && list.length > 0) {
      const last = list[list.length - 1] as CdsElement;
      const after = { ...last, start: last.end, end: last.end, text: "" };
      add(
        "add_element",
        "harmless",
        `${p.entity} (${p.service}.${p.set})`,
        pass,
        withLine(after, `${last.indent}TriageNote : String(40);\n`),
      );
      add(
        "add_required_element",
        "risky",
        `${p.entity} (${p.service}.${p.set})`,
        { decision: "WARN", rules: ["required_property_added"], ref: at("TriageCode") },
        withLine(after, `${last.indent}TriageCode : String(4) not null;\n`),
      );
      for (let i = 0; i + 1 < list.length; i++) {
        const a = list[i] as CdsElement;
        const c = list[i + 1] as CdsElement;
        if (a.end !== c.start || a.key || c.key || a.file !== c.file) continue;
        add(
          "reorder_elements",
          "harmless",
          `${p.entity}.${a.name} and ${c.name}`,
          pass,
          withLine(
            { ...a, end: c.end, text: a.text + c.text },
            c.text.endsWith("\n") ? c.text + a.text : `${c.text}\n${a.text.replace(/\r?\n$/, "")}`,
          ),
        );
      }
    }
    for (const c of p.columnLines) {
      add(
        "remove_column",
        "breaking",
        `${p.service}.${p.set}.${c.exposed}`,
        { decision: "BLOCK", rules: ["property_removed", "navigation_removed"], ref: at(c.exposed) },
        withLine(c, ""),
      );
      if (c.alias)
        add(
          "rename_alias",
          "breaking",
          `${p.service}.${p.set}.${c.exposed}`,
          { decision: "BLOCK", rules: ["property_removed", "navigation_removed"], ref: at(c.exposed) },
          withLine(c, c.text.replace(new RegExp(`\\bas\\s+${c.exposed}\\b`), `as ${c.exposed}_2`)),
        );
    }
    for (const a of p.actions) {
      const site = `${p.service}.${p.set}.${a.name}`;
      const ref = at(a.name);
      add(
        "remove_action",
        "breaking",
        site,
        { decision: "BLOCK", rules: ["operation_removed"], ref },
        withLine(a, ""),
      );
      if (a.params !== "")
        add(
          "drop_action_parameter",
          "breaking",
          site,
          { decision: "BLOCK", rules: ["parameter_removed"], ref },
          withLine(a, a.text.replace(/\([^)]*\)/, "()")),
        );
      if (a.returns)
        add(
          "drop_action_result",
          "breaking",
          site,
          { decision: "BLOCK", rules: ["operation_changed"], ref },
          withLine(a, a.text.replace(/\s*returns\s+[\w.]+/, "")),
        );
    }
    if (p.actionsOpen !== undefined) {
      const o = p.actionsOpen + 1;
      add(
        "add_action",
        "harmless",
        `${p.service}.${p.set}`,
        pass,
        withLine({ file: p.file, start: o, end: o, text: "" }, "\n    action triageCheck();"),
      );
    }
    add(
      "remove_projection",
      "breaking",
      `${p.service}.${p.set}`,
      { decision: "BLOCK", rules: ["entity_set_removed"], ref: at() },
      withLine({ file: p.file, start: p.start, end: p.end, text: "" }, ""),
    );
  }
  return out;
}

// ---------------------------------------------------------------- run

export function runContractCases(units: readonly ContractUnit[], per = I_PER_OPERATOR): CaseResult[] {
  const out: CaseResult[] = [];
  for (const unit of units) {
    const before = contractsOf(unit, unit.files);
    const service = [...before.keys()][0] ?? "";
    const all = unit.kind === "edmx" ? edmxCandidates(unit, service) : cdsCandidates(unit);
    const byOp = new Map<string, Candidate[]>();
    for (const c of all) byOp.set(c.op, [...(byOp.get(c.op) ?? []), c]);
    for (const [op, list] of [...byOp].sort(([a], [b]) => a.localeCompare(b)))
      for (const c of sample(list, per, `${op}|${unit.label}`)) {
        const base = {
          id: "",
          family: "contract" as const,
          op,
          kind: c.kind,
          source: unit.label,
          site: c.site,
          expected: c.expected,
        };
        try {
          const changes = diffServices(before, contractsOf(unit, c.files()));
          const decision = contractDecision(changes);
          const exact =
            c.kind === "harmless"
              ? decision === "PASS"
              : changes.some(
                  (x) => c.expected.rules.includes(x.rule) && placeMatches(x.path, c.expected.ref),
                );
          out.push({
            ...base,
            decision,
            correct: decision === c.expected.decision,
            exact,
            found: changes.slice(0, 4).map((x) => `${x.rule}@${x.path}`),
          });
        } catch (e) {
          out.push({
            ...base,
            decision: "ERROR",
            correct: false,
            exact: false,
            found: [],
            error: (e as Error).message,
          });
        }
      }
  }
  return out;
}
