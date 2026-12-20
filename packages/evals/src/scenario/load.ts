import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { parseAllDocuments } from "yaml";
import type { z } from "zod";
import {
  type ExpectedFinding,
  type FixtureDef,
  FixtureDef as FixtureSchema,
  type LandscapeDef,
  type ObjectDef,
  type ScenarioDef,
  ScenarioDef as ScenarioSchema,
  type SystemStateDef,
} from "./schema";

/**
 * Scenario loader: parses multi-document YAML, resolves `extends` against fixtures (or other
 * scenarios), checks referential integrity, derives the active object versions per system and
 * resolves `lineContains` into line numbers. Pure data handling, no gate logic.
 */

export class ScenarioError extends Error {
  constructor(
    readonly where: string,
    message: string,
  ) {
    super(`${where}: ${message}`);
    this.name = "ScenarioError";
  }
}

export interface ResolvedScenario extends ScenarioDef {
  /** Active version per object per system (0 or missing = absent), after baseline, imports and overrides. */
  activeVersions: Record<string, Record<string, number>>;
  /** Source file the scenario came from. */
  file?: string;
}

export interface LoadResult {
  scenarios: ResolvedScenario[];
  fixtures: Map<string, FixtureDef>;
}

type RawDoc = { file: string; index: number; data: unknown };

export function parseYamlDocuments(text: string, file = "<inline>"): RawDoc[] {
  const docs = parseAllDocuments(text, { prettyErrors: true });
  const out: RawDoc[] = [];
  const list = Array.isArray(docs) ? docs : [docs];
  list.forEach((doc, index) => {
    if (doc.errors.length > 0) {
      throw new ScenarioError(`${file}#${index}`, doc.errors.map((e) => e.message).join("; "));
    }
    const data = doc.toJS({ maxAliasCount: 1000 });
    if (data === null || data === undefined) return; // empty document (e.g. trailing ---)
    out.push({ file, index, data });
  });
  return out;
}

function formatZod(err: z.ZodError): string {
  return err.issues
    .slice(0, 8)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

export function loadDocuments(raws: RawDoc[], externalFixtures: FixtureDef[] = []): LoadResult {
  const fixtures = new Map<string, FixtureDef>(externalFixtures.map((f) => [f.id, f]));
  const pending: Array<{ def: ScenarioDef; file: string }> = [];

  for (const raw of raws) {
    const kind = (raw.data as { kind?: string })?.kind ?? "scenario";
    const where = `${raw.file}#${raw.index}`;
    if (kind === "fixture") {
      const parsed = FixtureSchema.safeParse(raw.data);
      if (!parsed.success) throw new ScenarioError(where, formatZod(parsed.error));
      if (fixtures.has(parsed.data.id))
        throw new ScenarioError(where, `duplicate fixture id ${parsed.data.id}`);
      fixtures.set(parsed.data.id, parsed.data);
    } else {
      const parsed = ScenarioSchema.safeParse(raw.data);
      if (!parsed.success) throw new ScenarioError(where, formatZod(parsed.error));
      pending.push({ def: parsed.data, file: raw.file });
    }
  }

  const byId = new Map<string, ScenarioDef>();
  for (const p of pending) {
    if (byId.has(p.def.id)) throw new ScenarioError(p.file, `duplicate scenario id ${p.def.id}`);
    byId.set(p.def.id, p.def);
  }

  const scenarios: ResolvedScenario[] = pending.map(({ def, file }) => {
    const landscape = resolveLandscape(def, fixtures, byId, new Set());
    const merged: ScenarioDef = { ...def, landscape };
    checkIntegrity(merged);
    const activeVersions = deriveActiveVersions(merged.landscape);
    const resolved: ResolvedScenario = { ...merged, activeVersions, file };
    resolveLineContains(resolved);
    return resolved;
  });

  return { scenarios, fixtures };
}

function resolveLandscape(
  def: ScenarioDef,
  fixtures: Map<string, FixtureDef>,
  scenarios: Map<string, ScenarioDef>,
  seen: Set<string>,
): LandscapeDef {
  if (!def.extends) return def.landscape;
  if (seen.has(def.id)) throw new ScenarioError(def.id, "circular extends");
  seen.add(def.id);
  const fixture = fixtures.get(def.extends);
  let base: LandscapeDef;
  if (fixture) {
    base = fixture.landscape;
  } else {
    const parent = scenarios.get(def.extends);
    if (!parent) throw new ScenarioError(def.id, `extends unknown fixture or scenario "${def.extends}"`);
    base = resolveLandscape(parent, fixtures, scenarios, seen);
  }
  return mergeLandscapes(base, def.landscape);
}

export function mergeLandscapes(base: LandscapeDef, overlay: LandscapeDef): LandscapeDef {
  const systems = new Map(base.systems.map((s) => [s.sid, s]));
  for (const s of overlay.systems) systems.set(s.sid, s);

  const objects = new Map<string, ObjectDef>(
    base.objects.map((o) => [o.key, { ...o, versions: [...o.versions] }]),
  );
  for (const o of overlay.objects) {
    const existing = objects.get(o.key);
    if (!existing) {
      objects.set(o.key, { ...o, versions: [...o.versions] });
      continue;
    }
    const versions = new Map(existing.versions.map((v) => [v.v, v]));
    for (const v of o.versions) versions.set(v.v, v);
    objects.set(o.key, {
      key: o.key,
      // the schema defaults package to $TMP; keep the base package unless the overlay names a real one
      package: o.package !== "$TMP" ? o.package : existing.package,
      versions: [...versions.values()].sort((a, b) => a.v - b.v),
    });
  }

  const transports = new Map(base.transports.map((t) => [t.id, t]));
  for (const t of overlay.transports) transports.set(t.id, t);

  const state: Record<string, SystemStateDef> = {};
  const sids = new Set([...Object.keys(base.state), ...Object.keys(overlay.state)]);
  for (const sid of sids) {
    const b = base.state[sid];
    const o = overlay.state[sid];
    if (!b) {
      state[sid] = o!;
      continue;
    }
    if (!o) {
      state[sid] = b;
      continue;
    }
    const cust = new Map(b.customizing.map((c) => [`${c.table}|${c.key}`, c]));
    for (const c of o.customizing) cust.set(`${c.table}|${c.key}`, c);
    state[sid] = {
      all: o.all ?? b.all,
      objects: { ...b.objects, ...o.objects },
      customizing: [...cust.values()],
      ...(b.integration || o.integration
        ? { integration: mergeIntegration(b.integration, o.integration) }
        : {}),
    };
  }

  return {
    systems: [...systems.values()],
    objects: [...objects.values()],
    transports: [...transports.values()],
    state,
    config: { ...base.config, ...overlay.config },
  };
}

type IntegrationState = NonNullable<SystemStateDef["integration"]>;

/** An overlay's integration settings over the base's; parameter values merge per iFlow. */
function mergeIntegration(
  b: IntegrationState | undefined,
  o: IntegrationState | undefined,
): IntegrationState {
  if (!b) return o as IntegrationState;
  if (!o) return b;
  const perIflow = <T>(x?: Record<string, Record<string, T>>, y?: Record<string, Record<string, T>>) => {
    if (!x && !y) return undefined;
    const out: Record<string, Record<string, T>> = { ...x };
    for (const [id, values] of Object.entries(y ?? {})) out[id] = { ...out[id], ...values };
    return out;
  };
  return {
    ...b,
    ...o,
    parameters: perIflow(b.parameters, o.parameters),
    deployed: perIflow(b.deployed, o.deployed),
    regressionCases: { ...b.regressionCases, ...o.regressionCases },
  };
}

function checkIntegrity(s: ScenarioDef): void {
  const where = s.id;
  const L = s.landscape;
  const sids = new Set(L.systems.map((x) => x.sid));
  const objects = new Map(L.objects.map((o) => [o.key, new Set(o.versions.map((v) => v.v))]));
  const transports = new Set(L.transports.map((t) => t.id));

  for (const o of L.objects) {
    const seen = new Set<number>();
    for (const v of o.versions) {
      if (seen.has(v.v)) throw new ScenarioError(where, `${o.key} has duplicate version ${v.v}`);
      seen.add(v.v);
      if (v.transport && !transports.has(v.transport)) {
        throw new ScenarioError(where, `${o.key} v${v.v} names unknown transport ${v.transport}`);
      }
    }
  }
  for (const t of L.transports) {
    for (const item of t.items) {
      const versions = objects.get(item.key);
      if (!versions) throw new ScenarioError(where, `transport ${t.id} carries unknown object ${item.key}`);
      if (item.op === "modify") {
        if (item.v === undefined)
          throw new ScenarioError(where, `transport ${t.id} item ${item.key} needs v`);
        if (!versions.has(item.v))
          throw new ScenarioError(where, `transport ${t.id}: ${item.key} has no v${item.v}`);
      }
    }
    for (const sid of Object.keys(t.imported)) {
      if (!sids.has(sid))
        throw new ScenarioError(where, `transport ${t.id} imported into unknown system ${sid}`);
    }
  }
  for (const [sid, st] of Object.entries(L.state)) {
    if (!sids.has(sid)) throw new ScenarioError(where, `state for unknown system ${sid}`);
    for (const [key, v] of Object.entries(st.objects)) {
      const versions = objects.get(key);
      if (!versions) throw new ScenarioError(where, `state ${sid} names unknown object ${key}`);
      if (v !== 0 && !versions.has(v)) throw new ScenarioError(where, `state ${sid}: ${key} has no v${v}`);
    }
  }
  if (!transports.has(s.review.change))
    throw new ScenarioError(where, `review.change ${s.review.change} is not a transport`);
  if (!sids.has(s.review.target))
    throw new ScenarioError(where, `review.target ${s.review.target} is not a system`);
  for (const id of [...(s.review.pipeline ?? []), ...(s.review.bundle ?? []), ...(s.expected.order ?? [])]) {
    if (!transports.has(id)) throw new ScenarioError(where, `unknown transport ${id} in review/expected`);
  }
  for (const f of s.expected.findings) {
    if (f.object && !objects.has(f.object))
      throw new ScenarioError(where, `expected finding names unknown object ${f.object}`);
    if (f.lineContains && !f.object) throw new ScenarioError(where, "lineContains needs an object");
  }
  const rank = { PASS: 0, WARN: 1, BLOCK: 2 } as const;
  const ai = s.expected.ai;
  if (ai?.decision && rank[ai.decision] < rank[s.expected.decision])
    throw new ScenarioError(
      where,
      `expected.ai.decision ${ai.decision} is below the rules' ${s.expected.decision}`,
    );
  for (const f of ai?.findings ?? [])
    if (!objects.has(f.object))
      throw new ScenarioError(where, `expected AI finding names unknown object ${f.object}`);
}

/**
 * Active versions per system:
 *  1. baseline: `all: n` activates version n of every object whose version n has no transport
 *     (a transport-born version only becomes active by import or explicit state);
 *  2. transports imported into the system are applied in import order (`at`, else export order,
 *     else declaration order); deletions set the version to 0;
 *  3. explicit `objects` entries override.
 */
export function deriveActiveVersions(L: LandscapeDef): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const sys of L.systems) {
    const st = L.state[sys.sid];
    const active: Record<string, number> = {};
    if (st?.all !== undefined && st.all > 0) {
      for (const o of L.objects) {
        const v = o.versions.find((x) => x.v === st.all);
        if (v && !v.transport && !v.deleted) active[o.key] = v.v;
      }
    }
    const imports = L.transports
      .map((t, idx) => ({ t, idx, imp: t.imported[sys.sid] }))
      .filter((x) => x.imp !== undefined)
      .sort((a, b) => {
        const ka = a.imp!.at ?? a.t.exportedAt ?? "";
        const kb = b.imp!.at ?? b.t.exportedAt ?? "";
        return ka === kb ? a.idx - b.idx : ka < kb ? -1 : 1;
      });
    for (const { t } of imports) {
      for (const item of t.items) {
        if (item.op === "delete") active[item.key] = 0;
        else if (item.v !== undefined) active[item.key] = item.v;
      }
    }
    if (st) for (const [key, v] of Object.entries(st.objects)) active[key] = v;
    for (const [k, v] of Object.entries(active)) if (v === 0) delete active[k];
    out[sys.sid] = active;
  }
  return out;
}

/** The version of an object that the review looks at: the change's version, else the target's active one. */
export function reviewedVersion(s: ResolvedScenario, key: string): number | undefined {
  const change = s.landscape.transports.find((t) => t.id === s.review.change);
  const item = change?.items.find((i) => i.key === key && i.op === "modify");
  if (item?.v !== undefined) return item.v;
  return s.activeVersions[s.review.target]?.[key];
}

export function sourceOf(s: ResolvedScenario, key: string, v: number): string | undefined {
  const obj = s.landscape.objects.find((o) => o.key === key);
  const ver = obj?.versions.find((x) => x.v === v);
  if (!ver) return undefined;
  if (ver.source !== undefined) return ver.source;
  if (ver.files) {
    const main = Object.entries(ver.files).find(([name]) => name.endsWith(".abap"));
    return main?.[1];
  }
  return undefined;
}

function resolveLineContains(s: ResolvedScenario): void {
  const fix = (f: Partial<ExpectedFinding>) => {
    if (!f.lineContains || !f.object) return;
    const v = reviewedVersion(s, f.object);
    if (v === undefined)
      throw new ScenarioError(s.id, `lineContains: ${f.object} is neither in the change nor in the target`);
    const src = sourceOf(s, f.object, v);
    if (src === undefined) throw new ScenarioError(s.id, `lineContains: ${f.object} v${v} has no source`);
    const lines = src.split(/\r?\n/);
    const hits = lines.flatMap((l, i) => (l.includes(f.lineContains!) ? [i + 1] : []));
    if (hits.length === 0)
      throw new ScenarioError(s.id, `lineContains "${f.lineContains}" not found in ${f.object} v${v}`);
    if (hits.length > 1 && f.line === undefined) {
      throw new ScenarioError(
        s.id,
        `lineContains "${f.lineContains}" is ambiguous in ${f.object} v${v} (lines ${hits.join(", ")})`,
      );
    }
    f.line = hits.length === 1 ? hits[0] : f.line;
  };
  s.expected.findings.forEach(fix);
  s.expected.forbid.forEach(fix);
  s.expected.ai?.findings.forEach(fix);
}

/** Load every *.yaml / *.yml file under a directory (recursively), sorted by path. */
export function loadDirectory(dir: string, externalFixtures: FixtureDef[] = []): LoadResult {
  const files = listYaml(dir);
  const raws = files.flatMap((f) => parseYamlDocuments(readFileSync(f, "utf8"), f));
  return loadDocuments(raws, externalFixtures);
}

export function listYaml(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if ([".yaml", ".yml"].includes(extname(name))) out.push(p);
    }
  };
  walk(dir);
  return out;
}

export function loadText(text: string, file = "<inline>", externalFixtures: FixtureDef[] = []): LoadResult {
  return loadDocuments(parseYamlDocuments(text, file), externalFixtures);
}
