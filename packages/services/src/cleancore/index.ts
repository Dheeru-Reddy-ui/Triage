import type { AiRouter, CleanCoreFixT, DataMode } from "@triage/ai";
import {
  abapVersion,
  applyLineEdits,
  type CleanCoreCatalog,
  type CleanCoreLevel,
  type CleanCoreUse,
  checkPatch,
  entryLevel,
  errorNamespaceFor,
  FIELD_MAPS,
  introducedUses,
  isCodeKey,
  type LandscapeIndex,
  type LineEdit,
  levelTrend,
  mainFileName,
  nextTurn,
  type ObjectCleanCore,
  type ObjectVersion,
  objectCleanCore,
  objectType,
  REASON_TEXT,
  type Rollup,
  resolveConfig,
  rollup,
  ruleFix,
  stateFiles,
  type TrendPoint,
  uncached,
  useId,
  worst,
} from "@triage/core";
import { ServiceError } from "../errors";

/**
 * The clean-core advisor's reads (plan P10, ADR-028): the level of each SAP object an object uses,
 * rolled up per transport, package and system, the trend over time, and fix suggestions that are
 * shown only once abaplint finds nothing new with them.
 */

export interface UseView extends CleanCoreUse {
  /** Each successor with its own level: a released view is Level A. */
  successorLevels: Array<{ key: string; level: CleanCoreLevel; state: string }>;
  /** A fix can be suggested: a rule knows the successor's fields, or a model may write one. */
  fixable: "rules" | "model" | null;
}

export interface ObjectView extends Omit<ObjectCleanCore, "uses"> {
  package: string | null;
  uses: UseView[];
}

/** One analysis per object version and catalog: the code of a version never changes. */
const memo = new WeakMap<CleanCoreCatalog, Map<string, ObjectCleanCore>>();

/**
 * A pass over every version a system has had, with its code (the landscape source's `history`):
 * real code is read from git batch by batch and not kept.
 */
export type HistoryPass = (
  target: string,
  each: (batch: ReadonlyArray<readonly [string, ObjectVersion]>) => void | Promise<void>,
  skip?: (key: string, v: number) => boolean,
) => Promise<number>;

/** The levels of every version a system has had, graded once in the background for the trend. */
export interface HistoryLevels {
  status: "running" | "done" | "failed";
  /** Versions graded so far by this system's pass. */
  done: number;
  startedAt: string;
  ms?: number | undefined;
  error?: string | undefined;
}

export type TrendResult =
  | { status: "ready"; system: string; package: string | null; points: TrendPoint[]; versions: number }
  | { status: "pending"; system: string; package: string | null; done: number; startedAt: string }
  | { status: "failed"; system: string; package: string | null; error: string };

export class CleanCore {
  constructor(
    readonly catalog: CleanCoreCatalog,
    /** The Cloudification Repository's commit, for reports. */
    readonly commit?: string | undefined,
  ) {}

  /** The analysis of one version of an object (cached). */
  analyse(idx: LandscapeIndex, key: string, v: number | undefined): ObjectCleanCore {
    let cache = memo.get(this.catalog);
    if (!cache) {
      cache = new Map();
      memo.set(this.catalog, cache);
    }
    const id = `${key}#${v ?? "-"}`;
    const hit = cache.get(id);
    if (hit) return hit;
    const ver = v === undefined ? undefined : idx.version(key, v);
    const customer = resolveConfig(idx.landscape.config).customerNamespace;
    const r = isCodeKey(key)
      ? objectCleanCore(key, ver, { catalog: this.catalog, customer })
      : { key, ...(v !== undefined ? { v } : {}), cloud: false, level: null, uses: [] };
    if (cache.size > 50_000) cache.clear();
    cache.set(id, r);
    return r;
  }

  view(idx: LandscapeIndex, r: ObjectCleanCore, model: boolean): ObjectView {
    return {
      ...r,
      package: idx.packageOf(r.key) ?? null,
      uses: r.uses.map((u) => this.useView(u, model)),
    };
  }

  useView(u: CleanCoreUse, model: boolean): UseView {
    const successorLevels = u.successors.map((key) => {
      const l = entryLevel(this.catalog.get(key));
      return { key, level: l.level, state: l.state };
    });
    const rule =
      !u.write && u.level !== "A" && FIELD_MAPS[u.object] !== undefined && u.object.startsWith("TABL:")
        ? ("rules" as const)
        : undefined;
    return {
      ...u,
      successorLevels,
      fixable: rule ?? (u.level !== "A" && model ? "model" : null),
    };
  }

  /** An object as a system has it now. */
  object(idx: LandscapeIndex, sid: string, key: string): ObjectCleanCore {
    const v = idx.active(sid).get(key);
    if (v === undefined) throw new ServiceError(404, `${key} isn't in ${sid}`, "not_found");
    return this.analyse(idx, key, v);
  }

  /** A transport's objects as it ships them, against the target's versions before the import. */
  change(idx: LandscapeIndex, id: string, target: string): ChangeCleanCore {
    const t = idx.transports.get(id);
    if (!t) throw new ServiceError(404, `unknown change ${id}`, "not_found");
    const before = idx.active(target);
    const objects: ChangeObject[] = [];
    for (const item of t.items) {
      if (item.op === "delete" || item.v === undefined || !isCodeKey(item.key)) continue;
      const after = this.analyse(idx, item.key, item.v);
      const prevV = before.get(item.key);
      const prev = prevV === undefined ? undefined : this.analyse(idx, item.key, prevV);
      const introduced = introducedUses(prev, after);
      objects.push({
        ...after,
        before: prev ? { v: prev.v, level: prev.level } : null,
        introduced: introduced.map(useId),
        introducedLevel: worst(introduced.map((u) => u.level)) ?? null,
      });
    }
    return {
      change: id,
      target,
      level: worst(objects.map((o) => o.level ?? undefined)) ?? null,
      introduced: worst(objects.map((o) => o.introducedLevel ?? undefined)) ?? null,
      objects,
    };
  }

  /** Every object of a package in a system, with the rollup. */
  package(idx: LandscapeIndex, sid: string, pkg: string): { rollup: Rollup; objects: ObjectCleanCore[] } {
    const name = pkg.toUpperCase();
    const objects: ObjectCleanCore[] = [];
    for (const [key, v] of idx.active(sid)) {
      if ((idx.packageOf(key) ?? "").toUpperCase() !== name || !isCodeKey(key)) continue;
      objects.push(this.analyse(idx, key, v));
    }
    if (objects.length === 0)
      throw new ServiceError(404, `package ${name} has no code in ${sid}`, "not_found");
    return { rollup: rollup(objects), objects: objects.sort(byLevelThenKey) };
  }

  /** Each package of a system with its rollup, worst first. */
  system(
    idx: LandscapeIndex,
    sid: string,
  ): { rollup: Rollup; packages: Array<{ package: string } & Rollup> } {
    const by = new Map<string, ObjectCleanCore[]>();
    const all: ObjectCleanCore[] = [];
    for (const [key, v] of idx.active(sid)) {
      if (!isCodeKey(key)) continue;
      const r = this.analyse(idx, key, v);
      all.push(r);
      const pkg = idx.packageOf(key) ?? "";
      const list = by.get(pkg) ?? [];
      list.push(r);
      by.set(pkg, list);
    }
    const packages = [...by].map(([pkg, list]) => ({ package: pkg, ...rollup(list) }));
    packages.sort((a, b) => cmpLevel(b.level, a.level) || b.objects - a.objects || cmp(a.package, b.package));
    return { rollup: rollup(all), packages };
  }

  private histories = new Map<string, HistoryLevels>();
  /** The level of every version graded for a trend, by `key#v`: systems share most of them. */
  private graded = new Map<string, CleanCoreLevel | null>();

  /**
   * Grades every version `sid` has had, once and in the background (a failed pass starts again on
   * the next ask). The replayed history of production has about 16,000 versions of code; versions
   * another system's pass graded aren't read again.
   */
  history(idx: LandscapeIndex, sid: string, pass: HistoryPass, now = () => new Date()): HistoryLevels {
    const had = this.histories.get(sid);
    if (had && had.status !== "failed") return had;
    const customer = resolveConfig(idx.landscape.config).customerNamespace;
    const h: HistoryLevels = { status: "running", done: 0, startedAt: now().toISOString() };
    this.histories.set(sid, h);
    const started = performance.now();
    const cache = memo.get(this.catalog);
    const graded = this.graded;
    pass(
      sid,
      async (batch) => {
        let slice = performance.now();
        for (const [key, ver] of batch) {
          if (!isCodeKey(key)) continue;
          const id = `${key}#${ver.v}`;
          if (!graded.has(id)) {
            const known = cache?.get(id);
            // Each old version is read once: parse it without keeping the parse.
            graded.set(
              id,
              known
                ? known.level
                : uncached(() => objectCleanCore(key, ver, { catalog: this.catalog, customer }).level),
            );
            // Grading parses code: give other requests a turn every 25 ms of it.
            if (performance.now() - slice > 25) {
              await nextTurn();
              slice = performance.now();
            }
          }
          h.done++;
        }
      },
      (key, v) => !isCodeKey(key) || graded.has(`${key}#${v}`),
    ).then(
      () => {
        h.status = "done";
        h.ms = Math.round(performance.now() - started);
      },
      (e: unknown) => {
        h.status = "failed";
        h.error = e instanceof Error ? e.message : String(e);
      },
    );
    return h;
  }

  /**
   * Levels over time in a system, for one package or all of them: pending while the system's
   * history is being graded, which starts on the first ask.
   */
  trend(
    idx: LandscapeIndex,
    sid: string,
    pass: HistoryPass,
    o: { package?: string | undefined; months?: number } = {},
  ): TrendResult {
    const name = o.package?.toUpperCase() ?? null;
    const h = this.history(idx, sid, pass);
    if (h.status === "running")
      return { status: "pending", system: sid, package: name, done: h.done, startedAt: h.startedAt };
    if (h.status === "failed")
      return { status: "failed", system: sid, package: name, error: h.error ?? "unknown error" };
    const points = levelTrend(idx.landscape, sid, {
      include: (key) => isCodeKey(key) && (!name || (idx.packageOf(key) ?? "").toUpperCase() === name),
      level: (key, v) => {
        const id = `${key}#${v}`;
        return this.graded.has(id) ? (this.graded.get(id) ?? null) : this.analyse(idx, key, v).level;
      },
      months: o.months ?? 24,
    });
    return { status: "ready", system: sid, package: name, points, versions: h.done };
  }

  /**
   * The release policy's view of a transport's objects as it ships to `target`: each code object's
   * worst level and the worst level the transport adds, with the uses behind each, in words.
   */
  policyLevels(idx: LandscapeIndex, id: string, target: string): Map<string, PolicyLevels> {
    const out = new Map<string, PolicyLevels>();
    const words = (u: CleanCoreUse) => `${u.write ? "writes to" : "uses"} ${u.name}`;
    for (const o of this.change(idx, id, target).objects) {
      const added = new Set(o.introduced);
      out.set(o.key, {
        level: o.level,
        introduced: o.introducedLevel,
        uses: o.uses
          .filter((u) => u.level === o.level)
          .slice(0, 3)
          .map(words),
        introduced_uses: o.uses
          .filter((u) => added.has(useId(u)) && u.level === o.introducedLevel)
          .slice(0, 3)
          .map(words),
      });
    }
    return out;
  }
}

/** What the release policy's clean_core control reads for one object (P10). */
export interface PolicyLevels {
  level: CleanCoreLevel | null;
  introduced: CleanCoreLevel | null;
  uses: string[];
  introduced_uses: string[];
}

export interface ChangeObject extends ObjectCleanCore {
  before: { v?: number | undefined; level: CleanCoreLevel | null } | null;
  /** Ids of the uses this transport adds (`useId`). */
  introduced: string[];
  introducedLevel: CleanCoreLevel | null;
}

export interface ChangeCleanCore {
  change: string;
  target: string;
  /** The worst level of the objects as shipped. */
  level: CleanCoreLevel | null;
  /** The worst level among the uses the transport adds. */
  introduced: CleanCoreLevel | null;
  objects: ChangeObject[];
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpLevel(a: CleanCoreLevel | null, b: CleanCoreLevel | null): number {
  return cmp(a ?? "", b ?? "");
}

const byLevelThenKey = (a: ObjectCleanCore, b: ObjectCleanCore) =>
  cmpLevel(b.level, a.level) || cmp(a.key, b.key);

/** What a model is asked for a fix: the code, the use and its successors. */
export interface FixRequest {
  object: string;
  file: string;
  source: string;
  use: CleanCoreUse;
  successors: Array<{ key: string; level: CleanCoreLevel }>;
}

/** A model that writes a patch as line edits, or says why it doesn't. */
export type FixModel = (
  req: FixRequest,
) => Promise<{ edits: LineEdit[]; explanation: string; model?: string | undefined } | { declined: string }>;

/** The workspace's model as a fixer: the clean-core-fix prompt, its answer checked by the schema. */
export function routerFixModel(router: AiRouter, workspace: { id: string; dataMode: DataMode }): FixModel {
  return async (req) => {
    const numbered = req.source
      .split("\n")
      .map((l, i) => `${String(i + 1).padStart(4, " ")}  ${l}`)
      .join("\n");
    const asked = await router.ask<CleanCoreFixT>({
      prompt: "clean-core-fix",
      vars: {
        key: req.object,
        file: req.file,
        object: req.use.object,
        why: `Level ${req.use.level}, ${REASON_TEXT[req.use.reason]}`,
        line: String(req.use.line),
        count: String(req.use.count),
        successors:
          req.successors.length > 0
            ? req.successors.map((s) => `${s.key} (Level ${s.level})`).join(", ")
            : "none listed in the Cloudification Repository",
        code: numbered,
      },
      workspace: workspace.id,
      mode: workspace.dataMode,
    });
    if (!asked.ok) return { declined: `the model didn't answer: ${asked.reason}` };
    if (asked.output.type === "decline") return { declined: `the model declined: ${asked.output.reason}` };
    return {
      edits: asked.output.edits,
      explanation: asked.output.explanation,
      model: `${asked.provider}/${asked.model}`,
    };
  };
}

export type FixSuggestion =
  | {
      status: "verified";
      object: string;
      use: string;
      file: string;
      before: string;
      after: string;
      by: "rules" | "model";
      explanation: string;
      successor: string | null;
      levelBefore: CleanCoreLevel | null;
      levelAfter: CleanCoreLevel | null;
      check: { tool: "abaplint"; newIssues: 0; checked: number };
    }
  | {
      status: "rejected";
      object: string;
      use: string;
      by: "rules" | "model";
      reason: string;
      newIssues?: Array<{ row?: number | undefined; message: string }> | undefined;
    }
  | {
      status: "none";
      object: string;
      use: string;
      reason: string;
      /** A model may write the fix the rules don't: ask again with one. */
      modelMay?: true | undefined;
    };

/**
 * A fix for one use in one object of a change, checked in the target with the change imported: the
 * patch must leave abaplint with nothing new, and the object must use the SAP object less.
 */
export async function suggestFix(q: {
  idx: LandscapeIndex;
  advisor: CleanCore;
  change: string;
  target: string;
  object: string;
  use: string;
  model?: FixModel | undefined;
}): Promise<FixSuggestion> {
  const { idx, advisor } = q;
  const t = idx.transports.get(q.change);
  if (!t) throw new ServiceError(404, `unknown change ${q.change}`, "not_found");
  const item = t.items.find((i) => i.key === q.object && i.op !== "delete" && i.v !== undefined);
  if (!item || item.v === undefined)
    throw new ServiceError(404, `${q.change} doesn't ship ${q.object}`, "not_found");
  const shipped = advisor.analyse(idx, q.object, item.v);
  const use = shipped.uses.find((u) => useId(u) === q.use || u.object === q.use);
  if (!use) throw new ServiceError(404, `${q.object} doesn't use ${q.use}`, "not_found");
  const none = (reason: string): FixSuggestion => ({
    status: "none",
    object: q.object,
    use: useId(use),
    reason,
  });
  if (use.level === "A") return none("a released API needs no fix");
  const type = objectType(q.object);
  if (type === "FUNC") return none("fixes for function modules can't be checked yet");

  // The target with the change imported: where the patch must check clean.
  const active = new Map(idx.active(q.target));
  for (const i of t.items) {
    if (i.op === "delete") active.delete(i.key);
    else if (i.v !== undefined) active.set(i.key, i.v);
  }
  const state = stateFiles(idx, active);
  const file = use.file ?? mainFileName(state, q.object);
  if (!file) return none(`${q.object} has no code file in ${q.target}`);
  const ver = idx.version(q.object, item.v);
  const source = use.file
    ? ver?.files?.[use.file]
    : (ver?.source ?? (ver?.files ? ver.files[file] : undefined));
  if (source === undefined) return none(`the code of ${q.object} isn't loaded`);

  let by: "rules" | "model";
  let after: string;
  let explanation: string;
  let successor: string | null = null;
  const rule = !use.write && FIELD_MAPS[use.object] ? ruleFix(source, use.object) : undefined;
  if (rule && "after" in rule) {
    by = "rules";
    after = rule.after;
    successor = rule.view;
    explanation = `Reads ${rule.view.slice(5)}, the released successor of ${use.name}, instead of ${use.name} (${rule.statements} statement${rule.statements === 1 ? "" : "s"}). Each column keeps its old name as an alias, so the code that reads the result is unchanged.`;
  } else if (q.model) {
    const successors = use.successors.map((key) => ({
      key,
      level: entryLevel(advisor.catalog.get(key)).level,
    }));
    const answer = await q.model({ object: q.object, file, source, use, successors });
    if ("declined" in answer) return none(answer.declined);
    const applied = applyLineEdits(source, answer.edits);
    if ("declined" in applied)
      return { status: "rejected", object: q.object, use: useId(use), by: "model", reason: applied.declined };
    by = "model";
    after = applied.after;
    explanation = answer.explanation;
    successor = successors[0]?.key ?? null;
  } else {
    return {
      ...none(
        rule && "declined" in rule
          ? `the rule can't rewrite it (${rule.declined}), and no model is set up for this workspace`
          : "no rule fits this use, and no model is set up for this workspace",
      ),
      modelMay: true,
    } as FixSuggestion;
  }

  const customer = resolveConfig(idx.landscape.config).customerNamespace;
  const system = idx.system(q.target);
  const check = checkPatch(state, q.object, file, after, {
    version: abapVersion(system.components),
    errorNamespace: errorNamespaceFor(customer),
  });
  if (!check.passed)
    return {
      status: "rejected",
      object: q.object,
      use: useId(use),
      by,
      reason: check.reason ?? "abaplint finds something new",
      newIssues: check.newIssues.map((i) => ({ row: i.row, message: i.message })),
    };
  // The patched object must use the SAP object less than before.
  const patchedVer = ver?.files
    ? { ...ver, files: { ...ver.files, [file]: after } }
    : { ...(ver ?? { v: item.v }), source: after };
  const patched = objectCleanCore(q.object, patchedVer, { catalog: advisor.catalog, customer });
  const still = patched.uses.find((u) => useId(u) === useId(use));
  if (still && still.count >= use.count)
    return {
      status: "rejected",
      object: q.object,
      use: useId(use),
      by,
      reason: `the patch still uses ${use.name} as often as before`,
    };
  return {
    status: "verified",
    object: q.object,
    use: useId(use),
    file,
    before: source,
    after,
    by,
    explanation,
    successor,
    levelBefore: shipped.level,
    levelAfter: patched.level,
    check: { tool: "abaplint", newIssues: 0, checked: check.checked },
  };
}

export { REASON_TEXT };
