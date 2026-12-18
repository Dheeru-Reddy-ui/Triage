import { Config, type IObject, type Issue, MemoryFile, Registry, RulesRunner, Version } from "@abaplint/core";
import { type ActiveMap, type LandscapeIndex, objectName, objectType } from "../model/landscape";
import type { FuncParam, ObjectVersion } from "../model/types";
import { hashParts } from "./hash";
import { normLine } from "./parse";
import { fileStem } from "./source";
import { ddicXml, type FugrFunction, fugrXml, progXml } from "./xml";

/**
 * Runs abaplint's syntax check over the objects active in a system state. This is the "syntax in
 * the target system's context" engine: the registry holds exactly what the target would hold, at the
 * target's ABAP release, so unknown classes, methods, parameters, constants, types, tables, fields
 * and includes show up as errors. `checkFiles` checks a whole state (memoized by content);
 * `AbapWorkspace` keeps one state parsed and checks only what a change can affect.
 */

export interface WorkspaceFile {
  name: string;
  content: string;
  key: string;
  /** Lines added in front of the scenario source (a FUNCTION wrapper), subtracted from issue rows. */
  rowOffset: number;
}

export interface AbapIssue {
  key: string;
  /** 1-based row in the object's own source; undefined for XML-only objects. */
  row?: number | undefined;
  rule: string;
  message: string;
  lineText: string;
  /** key|rule|message|normalized line: stable across line shifts. */
  fingerprint: string;
}

export const ERROR_RULES = [
  "parser_error",
  "structure",
  "check_syntax",
  "unknown_types",
  "check_include",
  "cds_parser_error",
] as const;

/** Maps a SAP_BASIS level like "758 SP02" to the abaplint version that parses it. */
export function abapVersion(components: Record<string, string> | undefined): Version {
  const basis = components?.SAP_BASIS ?? components?.sap_basis;
  if (!basis) return Version.v758;
  const m = /^(\d{3,4})(?: SP(\d+))?/.exec(basis);
  if (!m) return Version.v758;
  const rel = Number(m[1]);
  const sp = Number(m[2] ?? 0);
  if (rel < 702) return Version.v700;
  if (rel < 740) return Version.v702;
  if (rel === 740) return sp >= 8 ? Version.v740sp08 : sp >= 5 ? Version.v740sp05 : Version.v740sp02;
  const direct: Record<number, Version> = {
    750: Version.v750,
    751: Version.v751,
    752: Version.v752,
    753: Version.v753,
    754: Version.v754,
    755: Version.v755,
    756: Version.v756,
    757: Version.v757,
    758: Version.v758,
  };
  if (direct[rel]) return direct[rel];
  if (rel > 758 && rel < 800) return Version.v758;
  return Version.v816;
}

function startsWithFunction(src: string): boolean {
  for (const raw of src.split(/\r?\n/)) {
    const l = raw.trim();
    if (l === "" || l.startsWith("*") || l.startsWith('"')) continue;
    return /^FUNCTION\s/i.test(l);
  }
  return false;
}

/** Files abaplint needs to represent a system state. */
export function stateFiles(idx: LandscapeIndex, active: ActiveMap): WorkspaceFile[] {
  const files: WorkspaceFile[] = [];
  const groups = new Map<string, Array<{ key: string; ver: ObjectVersion }>>();

  for (const [key, v] of active) {
    const ver = idx.version(key, v);
    if (!ver || ver.deleted) continue;
    const type = objectType(key);
    const stem = fileStem(key);
    if (ver.files && type !== "FUNC") {
      for (const [name, content] of Object.entries(ver.files))
        files.push({ name, content, key, rowOffset: 0 });
      continue;
    }
    switch (type) {
      case "CLAS":
      case "INTF":
        if (ver.source !== undefined)
          files.push({ name: `${stem}.${type.toLowerCase()}.abap`, content: ver.source, key, rowOffset: 0 });
        break;
      case "PROG": {
        if (ver.source === undefined) break;
        const pt = ver.attrs?.programType;
        files.push({ name: `${stem}.prog.abap`, content: ver.source, key, rowOffset: 0 });
        files.push({
          name: `${stem}.prog.xml`,
          content: progXml(objectName(key), pt === "include" ? "I" : pt === "module_pool" ? "M" : "1"),
          key,
          rowOffset: 0,
        });
        break;
      }
      case "FUNC": {
        const group = (ver.attrs?.group ?? objectName(key)).toUpperCase();
        const list = groups.get(group) ?? [];
        list.push({ key, ver });
        groups.set(group, list);
        break;
      }
      case "TABL":
      case "DTEL":
      case "DOMA":
      case "TTYP":
        if (ver.ddic) {
          let rowKind: "S" | "E" | "R" | undefined;
          if (ver.ddic.kind === "tableType") {
            const row = ver.ddic.rowType.toUpperCase();
            rowKind = active.has(`DTEL:${row}`) ? "E" : active.has(`CLAS:${row}`) ? "R" : "S";
          }
          files.push({
            name: `${stem}.${type.toLowerCase()}.xml`,
            content: ddicXml(objectName(key), ver.ddic, rowKind),
            key,
            rowOffset: 0,
          });
        }
        break;
      case "DDLS":
        if (ver.source !== undefined)
          files.push({ name: `${stem}.ddls.asddls`, content: ver.source, key, rowOffset: 0 });
        break;
      default:
        break;
    }
  }

  for (const [group, fms] of groups) {
    const g = group.toLowerCase().replace(/\//g, "#");
    const groupKey = `FUGR:${group}`;
    // A group the state holds with its own files (real code) already supplies the XML with every
    // signature and the includes; only seeded modules without one get a synthesized frame.
    const groupVersion = active.has(groupKey)
      ? idx.version(groupKey, active.get(groupKey) as number)
      : undefined;
    if (!groupVersion?.files || groupVersion.deleted) {
      const fns: FugrFunction[] = fms.map(({ key, ver }) => ({
        name: objectName(key),
        rfc: ver.attrs?.rfc === true,
        params: (ver.attrs?.params ?? []) as FuncParam[],
      }));
      files.push({ name: `${g}.fugr.xml`, content: fugrXml(group, fns), key: groupKey, rowOffset: 0 });
      files.push({
        name: `${g}.fugr.l${g}top.abap`,
        content: `FUNCTION-POOL ${g}.`,
        key: groupKey,
        rowOffset: 0,
      });
      files.push({
        name: `${g}.fugr.sapl${g}.abap`,
        content: `INCLUDE l${g}top.`,
        key: groupKey,
        rowOffset: 0,
      });
    }
    for (const { key, ver } of fms) {
      const name = objectName(key);
      const fmStem = name.toLowerCase().replace(/\//g, "#");
      if (ver.files) {
        for (const [fname, content] of Object.entries(ver.files))
          if (fname.endsWith(".abap")) files.push({ name: fname, content, key, rowOffset: 0 });
        continue;
      }
      const src = ver.source ?? "";
      const wrapped = startsWithFunction(src);
      files.push({
        name: `${g}.fugr.${fmStem}.abap`,
        content: wrapped ? src : `FUNCTION ${name.toLowerCase()}.\n${src}\nENDFUNCTION.`,
        key,
        rowOffset: wrapped ? 0 : 1,
      });
    }
  }
  return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export interface CheckOptions {
  version: Version;
  errorNamespace: string;
}

function newRegistry(opts: CheckOptions): Registry {
  const rules: Record<string, boolean> = {};
  for (const r of ERROR_RULES) rules[r] = true;
  return new Registry(
    new Config(
      JSON.stringify({
        global: { files: "/**/*.*" },
        syntax: { version: opts.version, errorNamespace: opts.errorNamespace },
        rules,
      }),
    ),
  );
}

const baseName = (path: string) => path.replace(/^.*[\\/]/, "").toLowerCase();

/** Maps abaplint issues to workspace objects; `group` names the bucket an issue belongs to. */
function toIssues(
  issues: readonly Issue[],
  byName: ReadonlyMap<string, WorkspaceFile>,
  group: (issue: Issue) => string | undefined = () => "",
): Map<string, AbapIssue[]> {
  const out = new Map<string, AbapIssue[]>();
  const seen = new Set<string>();
  for (const issue of issues) {
    const wf = byName.get(baseName(issue.getFilename()));
    if (!wf) continue;
    const bucket = group(issue);
    if (bucket === undefined) continue;
    const isXml = wf.name.toLowerCase().endsWith(".xml");
    const rawRow = issue.getStart().getRow();
    const row = isXml ? undefined : Math.max(1, rawRow - wf.rowOffset);
    const lineText = isXml ? "" : (wf.content.split(/\r?\n/)[rawRow - 1] ?? "");
    const rule = issue.getKey();
    const message = issue.getMessage();
    // An include nobody includes is dead code, not a syntax error.
    if (rule === "check_include" && /not used anywhere/i.test(message)) continue;
    const fingerprint = `${wf.key}|${rule}|${message.toLowerCase()}|${normLine(lineText)}`;
    const dedupe = `${fingerprint}|${row ?? ""}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const list = out.get(bucket) ?? [];
    list.push({ key: wf.key, row, rule, message, lineText: lineText.trim(), fingerprint });
    out.set(bucket, list);
  }
  return out;
}

const issueCache = new Map<string, AbapIssue[]>();

/** abaplint errors for every object in the file set (memoized by content). */
export function checkFiles(files: readonly WorkspaceFile[], opts: CheckOptions): AbapIssue[] {
  const cacheKey = hashParts([
    opts.version,
    opts.errorNamespace,
    ...files.flatMap((f) => [f.name, f.content]),
  ]);
  const hit = issueCache.get(cacheKey);
  if (hit) return hit;
  const reg = newRegistry(opts);
  const byName = new Map<string, WorkspaceFile>();
  for (const f of files) {
    byName.set(f.name.toLowerCase(), f);
    reg.addFile(new MemoryFile(f.name, f.content));
  }
  reg.parse();
  const out = toIssues(reg.findIssues(), byName).get("") ?? [];
  if (issueCache.size > 2000) issueCache.clear();
  issueCache.set(cacheKey, out);
  return out;
}

/** ABAP source without comments and without the text of '...' and `...` literals. */
export function codeOnly(src: string): string {
  const out: string[] = [];
  for (const line of src.split(/\r?\n/)) {
    if (line.startsWith("*")) {
      out.push("");
      continue;
    }
    let res = "";
    let quote: string | undefined;
    for (const c of line) {
      if (quote) {
        if (c === quote) quote = undefined;
        // String templates keep their text: embedded expressions are code.
        else if (quote === "|") res += c;
        continue;
      }
      if (c === '"') break;
      if (c === "'" || c === "`" || c === "|") {
        quote = c;
        res += " ";
        continue;
      }
      res += c;
    }
    out.push(res);
  }
  return out.join("\n");
}

/**
 * The part of an object's file that other objects can depend on: a class's definition section and
 * local definitions, a function group's signatures; for everything else, all of it.
 */
export function definitionPart(type: string, file: string, code: string): string {
  if (type === "CLAS") {
    if (/\.clas\.(locals_imp|testclasses|macros)\.abap$/.test(file)) return "";
    if (/\.clas\.abap$/.test(file)) {
      const m = /^[ \t]*CLASS\s+\S+\s+IMPLEMENTATION\b/im.exec(code);
      return m ? code.slice(0, m.index) : code;
    }
    return code;
  }
  if (type === "FUGR") return file.endsWith(".fugr.xml") ? code : "";
  return code;
}

/** The next turn of the event loop, so a server answers other requests (core has no runtime types). */
export function nextTurn(): Promise<void> {
  const g = globalThis as {
    setImmediate?: (cb: () => void) => unknown;
    setTimeout?: (cb: () => void, ms: number) => unknown;
  };
  return new Promise((resolve) => {
    if (g.setImmediate) g.setImmediate(resolve);
    else if (g.setTimeout) g.setTimeout(resolve, 0);
    else resolve();
  });
}

/** Issues before and after a change, for the objects whose analysis it can alter. */
export interface Comparison {
  before: AbapIssue[];
  after: AbapIssue[];
  checked: number;
}

const byName = (files: readonly WorkspaceFile[]) => new Map(files.map((f) => [f.name.toLowerCase(), f]));

const NAME = /(?:\/[A-Z0-9_]+\/)?[A-Z_][A-Z0-9_]*/g;
const objectId = (o: IObject) => `${o.getType()} ${o.getName()}`;

/** Semantic caches abaplint keeps on its objects (abaplint 2.120): cleared when a dependency changes. */
interface AbaplintCaches {
  syntaxResult?: unknown;
  def?: unknown;
  parsedType?: unknown;
}

/**
 * One parsed abaplint registry for a system state. A review applies its change to the registry in
 * place, checks only the objects whose analysis the change can alter, and reverts. Parsing dominates
 * on real code (10 s for 1,000 objects); a review then costs what its change touches.
 *
 * Which objects a change can alter: the changed objects, every object whose code names one of them,
 * and, transitively, every object whose *definition* names one (a class's definition section, an
 * interface, a function module signature, a DDIC object): only a changed definition can affect the
 * objects that use it. Names are found in code only, without comments and string literals.
 */
export class AbapWorkspace {
  private readonly reg: Registry;
  private readonly files = new Map<string, WorkspaceFile>();
  private readonly memo = new Map<string, AbapIssue[]>();
  private readonly users = new Map<string, Set<string>>();
  private readonly definitionUsers = new Map<string, Set<string>>();
  /** Set when a change could not be reverted: the workspace no longer matches its state. */
  broken = false;

  /** `parse: false` leaves parsing to the caller (`AbapWorkspace.parsed`). */
  constructor(
    files: readonly WorkspaceFile[],
    readonly opts: CheckOptions,
    parse = true,
  ) {
    this.reg = newRegistry(opts);
    for (const f of files) {
      this.files.set(f.name.toLowerCase(), f);
      this.reg.addFile(new MemoryFile(f.name, f.content));
    }
    if (!parse) return;
    this.reg.parse();
    for (const o of this.reg.getObjects()) this.index(o);
  }

  /**
   * A workspace parsed without holding the event loop: it yields every few objects, so a server keeps
   * answering while it parses a whole system (seconds on real code).
   */
  static async parsed(files: readonly WorkspaceFile[], opts: CheckOptions): Promise<AbapWorkspace> {
    const ws = new AbapWorkspace(files, opts, false);
    let n = 0;
    const breathe = async () => {
      if (++n % 25 === 0) await nextTurn();
    };
    await ws.reg.parseAsync({ progress: { set() {}, tickSync() {}, tick: breathe } });
    for (const o of ws.reg.getObjects()) {
      ws.index(o);
      await breathe();
    }
    return ws;
  }

  private index(o: IObject): void {
    const id = objectId(o);
    const add = (map: Map<string, Set<string>>, text: string) => {
      for (const name of text.toUpperCase().match(NAME) ?? []) {
        let set = map.get(name);
        if (!set) {
          set = new Set();
          map.set(name, set);
        }
        set.add(id);
      }
    };
    for (const f of o.getFiles()) {
      const file = baseName(f.getFilename());
      const code = file.endsWith(".xml") ? f.getRaw() : codeOnly(f.getRaw());
      add(this.users, code);
      add(this.definitionUsers, definitionPart(o.getType(), file, code));
    }
  }

  private object(id: string): IObject | undefined {
    return this.reg.getObject(id.slice(0, 4), id.slice(5)) as IObject | undefined;
  }

  /**
   * Names other objects use for an object: its own; for a function group also its modules and
   * includes, read from the file names in this state and in `next` (a change can add modules).
   */
  private namesOf(id: string, next: ReadonlyMap<string, WorkspaceFile>): string[] {
    const own = id.slice(5);
    const names = new Set([own]);
    const type = id.slice(0, 4);
    if (type === "FUGR") {
      const prefix = `${own.toLowerCase().replace(/\//g, "#")}.fugr.`;
      for (const files of [this.files, next])
        for (const name of files.keys()) {
          if (!name.startsWith(prefix)) continue;
          const part = name.slice(prefix.length).split(".")[0] as string;
          if (part !== "xml") names.add(part.toUpperCase().replace(/#/g, "/"));
        }
    }
    if (type === "TYPE")
      for (const name of this.users.keys()) if (name.startsWith(`${own}_`)) names.add(name);
    return [...names];
  }

  /** Objects to re-check when `changed` change, and those of them whose definitions may change. */
  affected(
    changed: ReadonlySet<string>,
    next: ReadonlyMap<string, WorkspaceFile> = this.files,
  ): { check: Set<string>; definitions: Set<string> } {
    const check = new Set(changed);
    const definitions = new Set(changed);
    const queue = [...changed];
    while (queue.length > 0) {
      const id = queue.pop() as string;
      for (const name of this.namesOf(id, next)) {
        for (const u of this.users.get(name) ?? []) check.add(u);
        for (const u of this.definitionUsers.get(name) ?? [])
          if (!definitions.has(u)) {
            definitions.add(u);
            check.add(u);
            queue.push(u);
          }
      }
    }
    return { check, definitions };
  }

  private run(ids: Iterable<string>, byName: ReadonlyMap<string, WorkspaceFile>): Map<string, AbapIssue[]> {
    const objects: IObject[] = [];
    const out = new Map<string, AbapIssue[]>();
    for (const id of ids) {
      const o = this.object(id);
      if (!o) continue;
      objects.push(o);
      out.set(id, []);
    }
    if (objects.length === 0) return out;
    // A no-op unless a change made the registry dirty.
    this.reg.parse();
    const found = new RulesRunner(this.reg).runRules(objects as never);
    const grouped = toIssues(found, byName, (issue) => {
      const owner = this.reg.findObjectForFile(new MemoryFile(issue.getFilename(), "")) as
        | IObject
        | undefined;
      const id = owner ? objectId(owner) : undefined;
      return id !== undefined && out.has(id) ? id : undefined;
    });
    for (const [id, list] of grouped) out.set(id, list);
    return out;
  }

  /** Issues of these objects in the workspace's own state (memoized per object). */
  private base(ids: Iterable<string>): AbapIssue[] {
    const list = [...ids].sort();
    const missing = list.filter((id) => !this.memo.has(id));
    const found = this.run(missing, this.files);
    // Objects this state does not hold have no issues in it.
    for (const id of missing) this.memo.set(id, found.get(id) ?? []);
    return list.flatMap((id) => this.memo.get(id) ?? []);
  }

  /** Every issue of the state, as `checkFiles` reports it. */
  allIssues(): AbapIssue[] {
    return this.base([...this.reg.getObjects()].map(objectId));
  }

  private apply(target: ReadonlyMap<string, WorkspaceFile>, from: ReadonlyMap<string, WorkspaceFile>): void {
    for (const [name, f] of target) {
      const was = from.get(name);
      if (!was) this.reg.addFile(new MemoryFile(f.name, f.content));
      else if (was.content !== f.content) this.reg.updateFile(new MemoryFile(f.name, f.content));
    }
    for (const [name, f] of from)
      if (!target.has(name)) this.reg.removeFile(new MemoryFile(f.name, f.content));
  }

  private invalidate(check: ReadonlySet<string>, definitions: ReadonlySet<string>): void {
    for (const id of check) {
      const o = this.object(id) as (IObject & AbaplintCaches) | undefined;
      if (!o) continue;
      o.syntaxResult = undefined;
      if (!definitions.has(id)) continue;
      if (id.startsWith("CLAS ") || id.startsWith("INTF ")) o.def = undefined;
      if ("parsedType" in o) o.parsedType = undefined;
    }
    // The next parse recomputes the cleared class and interface definitions.
    (this.reg as unknown as { dirty: boolean }).dirty = true;
  }

  private ownerOf(f: WorkspaceFile): string | undefined {
    const o = this.reg.findObjectForFile(new MemoryFile(f.name, "")) as IObject | undefined;
    if (o) return objectId(o);
    const m = /^([^.]+)\.([a-z0-9]{4})\./i.exec(baseName(f.name));
    return m
      ? `${(m[2] as string).toUpperCase()} ${(m[1] as string).toUpperCase().replace(/#/g, "/")}`
      : undefined;
  }

  /** Objects whose files differ between this workspace's state and `target`. */
  private changedIn(target: ReadonlyMap<string, WorkspaceFile>): Set<string> {
    return this.changedBetween(this.files, target);
  }

  /** Objects whose files differ between two states. */
  private changedBetween(
    a: ReadonlyMap<string, WorkspaceFile>,
    b: ReadonlyMap<string, WorkspaceFile>,
  ): Set<string> {
    const changed = new Set<string>();
    for (const [name, f] of b) {
      const was = a.get(name);
      if (was?.content === f.content) continue;
      const id = this.ownerOf(was ?? f);
      if (id) changed.add(id);
    }
    for (const [name, f] of a) {
      if (b.has(name)) continue;
      const id = this.ownerOf(f);
      if (id) changed.add(id);
    }
    return changed;
  }

  /** How many files differ between this workspace's state and `files`; undefined past `limit`. */
  distance(files: ReadonlyMap<string, WorkspaceFile>, limit: number): number | undefined {
    let n = 0;
    for (const [name, f] of files)
      if (this.files.get(name)?.content !== f.content && ++n > limit) return undefined;
    for (const name of this.files.keys()) if (!files.has(name) && ++n > limit) return undefined;
    return n;
  }

  /**
   * `compare` for a state this workspace does not hold, `prev`, that is a few changes away from the one
   * it does (a release simulation: the target after the release's earlier imports). Everything either
   * state changes is applied and its analysis invalidated, but only what can differ between `prev` and
   * `next` is checked in both: what the step from one to the other changes and what depends on it, and
   * the objects the earlier imports changed, whose uses this workspace's index doesn't know. The other
   * objects the earlier imports affect have the same issues in both states, so `after` minus `before`
   * is again what `next` introduces. A simulation's later imports no longer re-check its earlier ones'
   * dependents.
   */
  compareBetween(prev: readonly WorkspaceFile[], next: readonly WorkspaceFile[]): Comparison {
    const from = byName(prev);
    const to = byName(next);
    const step = this.changedBetween(from, to);
    if (step.size === 0) return { before: [], after: [], checked: 0 };
    const drift = this.changedIn(from);
    const merged = new Map([...from, ...to]);
    const { check, definitions } = this.affected(new Set([...drift, ...this.changedIn(to)]), merged);
    const ids = [...new Set([...this.affected(step, merged).check, ...drift])].sort();
    let current: ReadonlyMap<string, WorkspaceFile> = this.files;
    try {
      this.apply(from, current);
      current = from;
      this.invalidate(check, definitions);
      const before = [...this.run(ids, from).values()].flat();
      this.apply(to, current);
      current = to;
      this.invalidate(check, definitions);
      const after = [...this.run(ids, to).values()].flat();
      return { before, after, checked: ids.length };
    } finally {
      this.revert(current, check, definitions);
    }
  }

  /**
   * Issues of every object whose analysis can differ between this state and `next`, in both states.
   * Issues of other objects are the same in both, so `after` minus `before` is what `next` introduces.
   */
  compare(next: readonly WorkspaceFile[]): Comparison {
    const target = byName(next);
    const changed = this.changedIn(target);
    if (changed.size === 0) return { before: [], after: [], checked: 0 };

    const { check, definitions } = this.affected(changed, target);
    const before = this.base(check);
    try {
      this.apply(target, this.files);
      this.invalidate(check, definitions);
      const after = [...this.run([...check].sort(), target).values()].flat();
      return { before, after, checked: check.size };
    } finally {
      this.revert(target, check, definitions);
    }
  }

  /** Puts the workspace back to its own state; when that fails it is marked broken and rebuilt. */
  private revert(
    target: ReadonlyMap<string, WorkspaceFile>,
    check: ReadonlySet<string>,
    definitions: ReadonlySet<string>,
  ): void {
    try {
      this.apply(this.files, target);
      this.invalidate(check, definitions);
    } catch {
      this.broken = true;
    }
  }
}

const workspaces = new Map<string, AbapWorkspace>();

const stateKey = (files: readonly WorkspaceFile[], opts: CheckOptions) =>
  hashParts([opts.version, opts.errorNamespace, ...files.flatMap((f) => [f.name, f.content])]);

let parses = 0;

/** How many states `workspaceFor` has parsed since start-up (for tests and diagnostics). */
export const statesParsed = () => parses;

/** How many files a state may differ by from a parsed one and still be checked against it. */
const NEAR = 400;

/**
 * What `next` introduces over `prev`. A parsed `prev` is used as it is. A `prev` within a few hundred
 * files of a parsed state (a release simulation's target after its earlier imports) is checked against
 * that state instead of being parsed whole: on real code a parse costs seconds and hundreds of
 * megabytes, and a simulation would pay it for every import.
 */
export function compareStates(
  prev: readonly WorkspaceFile[],
  next: readonly WorkspaceFile[],
  opts: CheckOptions,
): Comparison {
  const hit = workspaces.get(stateKey(prev, opts));
  if (hit && !hit.broken) return workspaceFor(prev, opts).compare(next);
  const from = byName(prev);
  let near: { ws: AbapWorkspace; d: number } | undefined;
  for (const ws of workspaces.values()) {
    if (ws.broken || ws.opts.version !== opts.version || ws.opts.errorNamespace !== opts.errorNamespace)
      continue;
    const d = ws.distance(from, near ? near.d - 1 : NEAR);
    if (d !== undefined) near = { ws, d };
  }
  if (near) return near.ws.compareBetween(prev, next);
  return workspaceFor(prev, opts).compare(next);
}

function cached(key: string): AbapWorkspace | undefined {
  const hit = workspaces.get(key);
  if (!hit || hit.broken) return undefined;
  workspaces.delete(key);
  workspaces.set(key, hit);
  return hit;
}

function keep(key: string, ws: AbapWorkspace): AbapWorkspace {
  parses++;
  workspaces.set(key, ws);
  if (workspaces.size > 3) workspaces.delete(workspaces.keys().next().value as string);
  return ws;
}

/** The workspace of a state, shared by reviews against it (the last three states are kept). */
export function workspaceFor(files: readonly WorkspaceFile[], opts: CheckOptions): AbapWorkspace {
  const key = stateKey(files, opts);
  return cached(key) ?? keep(key, new AbapWorkspace(files, opts));
}

const parsing = new Map<string, Promise<AbapWorkspace>>();

/** `workspaceFor` without holding the event loop while it parses (see `AbapWorkspace.parsed`). */
export async function workspaceForAsync(
  files: readonly WorkspaceFile[],
  opts: CheckOptions,
): Promise<AbapWorkspace> {
  const key = stateKey(files, opts);
  const hit = cached(key);
  if (hit) return hit;
  let p = parsing.get(key);
  if (!p) {
    p = AbapWorkspace.parsed(files, opts)
      .then((ws) => keep(key, ws))
      .finally(() => parsing.delete(key));
    parsing.set(key, p);
  }
  return p;
}

/** Error namespace for abaplint: the customer namespace plus local classes, types and interfaces. */
export function errorNamespaceFor(customerNs: RegExp): string {
  return `(?:${customerNs.source})|^(LCL_|TY_|LIF_)`;
}
