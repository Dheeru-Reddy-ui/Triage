import { parseAbap } from "./abap/parse";
import { isCodeKey, sourceOf } from "./abap/source";
import { abapVersion, checkFiles } from "./abap/workspace";
import { objectRefs } from "./graph/where-used";
import { type LandscapeIndex, objectName } from "./model/landscape";
import type { ChangeSet, GateConfig, ObjectVersion } from "./model/types";

export type BusinessTest = NonNullable<GateConfig["testCatalog"]>[number];
export interface ImpactTest {
  id: string;
  title: string;
  kind: "business" | "abap_unit";
  covers: string[];
  path: string[];
}

function sources(v: ObjectVersion | undefined) {
  const sources = new Set<string>();
  const main = sourceOf(v);
  if (main) sources.add(main);
  for (const [name, text] of Object.entries(v?.files ?? {})) if (/\.abap$/i.test(name)) sources.add(text);
  return sources;
}

function classes(src: string) {
  const found = new Set<string>();
  if (/\bFOR\s+TESTING\b/i.test(src)) {
    for (const s of parseAbap(src).stmts) {
      if (
        s.kind === "ClassDefinition" &&
        /\bFOR TESTING\b/.test(s.code) &&
        !/\bABSTRACT\b/.test(s.code) &&
        s.tokens[1]
      )
        found.add(s.tokens[1].upper);
    }
  }
  return found;
}

// Include local ABAP Unit files, which aren't part of the gate's main-source graph.
function indexObjects(idx: LandscapeIndex, active: ReadonlyMap<string, number>) {
  const users = new Map<string, Set<string>>();
  const units = new Map<string, Set<string>>();
  for (const [key, n] of active) {
    const v = idx.version(key, n);
    if (!v || v.deleted) continue;
    const refs = objectRefs(key, v);
    if (isCodeKey(key)) {
      const names = new Set<string>();
      for (const src of sources(v)) {
        if (src !== sourceOf(v)) refs.push(...objectRefs(key, { v: n, source: src }));
        for (const name of classes(src)) names.add(name);
      }
      if (names.size) units.set(key, names);
    }
    for (const ref of refs) {
      let set = users.get(ref.name);
      if (!set) {
        set = new Set();
        users.set(ref.name, set);
      }
      set.add(key);
    }
  }
  return { users, units };
}
const cache = new WeakMap<LandscapeIndex, Map<string, ReturnType<typeof indexObjects>>>();

// Only interchangeable business checks share coverage IDs. Branch on the most
// constrained uncovered requirement. Exhaustion must never return a partial suite.
function minimum(candidates: ImpactTest[]) {
  // Equivalent alternatives are interchangeable. Keep the first stable ID.
  const unique = new Map<string, ImpactTest>();
  for (const test of candidates) {
    const key = JSON.stringify([...test.covers].sort());
    if (!unique.has(key)) unique.set(key, test);
  }
  candidates = [...unique.values()];
  const options = new Map<string, ImpactTest[]>();
  for (const test of candidates)
    for (const id of test.covers) {
      const group = options.get(id) ?? [];
      group.push(test);
      options.set(id, group);
    }
  const groups = [...options].sort((a, b) => a[1].length - b[1].length);
  const forced = [...new Set(groups.flatMap(([, g]) => (g.length === 1 ? g : [])))];
  let best = candidates;
  let budget = 100000;
  function search(picked: ImpactTest[], covered: Set<string>) {
    if (picked.length >= best.length) return;
    if (--budget < 0)
      throw new Error(
        "Test catalog has too many overlapping alternatives. Split independent coverage groups.",
      );
    const next = groups.find(([id]) => !covered.has(id));
    if (!next) {
      best = picked;
      return;
    }
    for (const t of next[1]) search([...picked, t], new Set([...covered, ...t.covers]));
  }
  search(forced, new Set(forced.flatMap((t) => t.covers)));
  return best;
}

/** Traverse both old and incoming use sites. Select executable classes from the final state. */
export function testImpact(idx: LandscapeIndex, changes: ChangeSet[], target: string) {
  idx.system(target);
  let bySystem = cache.get(idx);
  if (!bySystem) {
    bySystem = new Map();
    cache.set(idx, bySystem);
  }
  let base = bySystem.get(target);
  if (!base) {
    base = indexObjects(idx, idx.active(target));
    bySystem.set(target, base);
  }
  const incoming = new Map<string, number>();
  const touched = new Set<string>();
  for (const t of changes) {
    for (const i of t.items) {
      touched.add(i.key);
      if (i.op === "delete") incoming.delete(i.key);
      else if (i.v !== undefined) incoming.set(i.key, i.v);
    }
    for (const c of t.customizing) touched.add("TABL:" + c.table.toUpperCase());
  }
  const delta = indexObjects(idx, incoming);
  const parent = new Map<string, string | null>([...touched].sort().map((k) => [k, null]));
  for (const key of parent.keys()) {
    const name = objectName(key).toUpperCase();
    for (const graph of [base, delta])
      for (const dependent of graph.users.get(name) ?? []) {
        if (!parent.has(dependent)) parent.set(dependent, key);
      }
  }
  function path(key: string) {
    const chain: string[] = [];
    for (let k: string | null | undefined = key; k; k = parent.get(k)) chain.push(k);
    return chain.reverse();
  }
  const units: ImpactTest[] = [];
  const available = new Set<string>();
  for (const graph of [base, delta])
    for (const [owner, names] of graph.units) {
      if ((touched.has(owner) ? delta : base) !== graph) continue;
      for (const name of names) {
        const id = "unit:" + owner + "#" + name;
        available.add(id);
        if (parent.has(owner))
          units.push({ id, title: name + " · " + owner, kind: "abap_unit", covers: [id], path: path(owner) });
      }
    }
  const catalog = idx.landscape.config.testCatalog ?? [];
  const candidates: ImpactTest[] = [];
  for (const t of catalog) {
    const hit = t.objects.find((k) => parent.has(k));
    if (hit)
      candidates.push({ id: t.id, title: t.title, kind: "business", covers: t.covers, path: path(hit) });
  }
  const tests = [...units, ...minimum(candidates.sort((a, b) => a.id.localeCompare(b.id)))].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  return { target, total: available.size + catalog.length, tests };
}

function methods(v: ObjectVersion | undefined) {
  const out = new Map<string, string>();
  const signatures = new Map<string, string[]>();
  const files = sources(v);
  const tests = new Set([...files].flatMap((src) => [...classes(src)]));
  for (const src of files) {
    let owner = "";
    for (const s of parseAbap(src).stmts) {
      if (s.kind === "ClassDefinition") owner = s.tokens[1]?.upper ?? "";
      if (s.kind === "EndClass") owner = "";
      if (s.kind === "MethodDef" && owner && !tests.has(owner)) {
        signatures.set(
          owner + "=>" + s.tokens[1]?.upper,
          s.tokens.map((t) => (t.kind === "id" ? t.upper : t.str)),
        );
      }
    }
  }
  for (const src of files) {
    let owner = "",
      method = "",
      body: string[] = [];
    for (const s of parseAbap(src).stmts) {
      if (s.kind === "ClassImplementation") owner = s.tokens[1]?.upper ?? "";
      if (s.kind === "EndClass") owner = "";
      if (s.kind === "MethodImplementation" && owner && !tests.has(owner)) {
        method = owner + "=>" + s.tokens[1]?.upper;
        body = [...(signatures.get(method) ?? [])];
      }
      if (method) body.push(...s.tokens.map((t) => (t.kind === "id" ? t.upper : t.str)));
      if (method && s.kind === "EndMethod") {
        out.set(method, JSON.stringify(body));
        method = "";
      }
    }
  }
  return out;
}

export function unitSkeletons(idx: LandscapeIndex, change: ChangeSet, target: string) {
  const result = [];
  for (const item of change.items) {
    if (!isCodeKey(item.key) || item.op === "delete") continue;
    const old = methods(idx.version(item.key, idx.active(target).get(item.key)));
    for (const [method, body] of methods(idx.version(item.key, item.v))) {
      if (old.get(method) === body) continue;
      const name: string = "ltc_change_" + (result.length + 1);
      const check = "test_" + method.split("=>").at(-1)?.toLowerCase().replace(/\W/g, "_").slice(0, 25);
      const code = [
        "CLASS " + name + " DEFINITION FINAL FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.",
        "  PRIVATE SECTION.",
        "    METHODS " + check + " FOR TESTING.",
        "ENDCLASS.",
        "CLASS " + name + " IMPLEMENTATION.",
        "  METHOD " + check + ".",
        '    " Arrange inputs and exercise ' + method.replace(/[^\w~/=>]/g, ""),
        "    cl_abap_unit_assert=>fail( msg = 'Replace with expected behaviour' ).",
        "  ENDMETHOD.",
        "ENDCLASS.",
      ].join("\n");
      const issues = checkFiles(
        [
          {
            name: "ztriage.prog.abap",
            key: "PROG:ZTRIAGE",
            content: "REPORT ztriage.\n" + code,
            rowOffset: 1,
          },
        ],
        { version: abapVersion(idx.system(target).components), errorNamespace: "^Z" },
      ).map((i) => i.message);
      result.push({ object: item.key, method, code, issues });
    }
  }
  return result;
}
