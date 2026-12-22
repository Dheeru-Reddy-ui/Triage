import { createHash } from "node:crypto";
import {
  type ChangeSet,
  type Conflict,
  LandscapeIndex,
  manualRetrofit,
  type ObjectVersion,
  planRetrofit,
  type RetrofitChoice,
  type RetrofitInput,
  validateRetrofit,
} from "@triage/core";
import { appendAudit, type Db, schema, type Tx, withWorkspace } from "@triage/db";
import { and, asc, eq } from "drizzle-orm";
import { ServiceError } from "./errors";
import type { actorOf } from "./principal";

const { deployments, retrofitItems } = schema;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export interface RetrofitLine {
  idx: LandscapeIndex;
  target: string;
  fork: ReadonlyMap<string, number>;
  // Imports already present when the project branched.
  baseline: ReadonlySet<string>;
  runUnit?: (input: {
    key: string;
    target: string;
    source: string;
    project: ReadonlyMap<string, string>;
  }) => Promise<boolean>;
}

// Keep the project fork separate from the release route. The replayed git history predates
// this fork. Subsequent workspace deployments feed the same queue as the sample imports.
export function kestrelRetrofit(original: LandscapeIndex): RetrofitLine {
  const prod = original.landscape.systems.find((s) => s.role === "PRD" && s.line === "N");
  if (!prod) throw new ServiceError(409, "No maintenance production snapshot.");
  const fork = new Map(original.active(prod.sid));
  const target = "K5D";
  const sample = prod.sid === "K4P";
  const baseline = new Set(
    original.landscape.transports.filter((t) => Object.keys(t.imported).length > 0).map((t) => t.id),
  );
  const project = Object.fromEntries(fork);
  const objects = [...original.landscape.objects];
  const transports = [...original.landscape.transports];
  if (sample) {
    const change: ChangeSet = {
      id: "K4DK900218",
      kind: "transport",
      author: "LENA",
      status: "released",
      description: "Round store totals and reconcile returns",
      tasks: [],
      attributes: {},
      customizing: [],
      imported: { K4Q: { rc: 0 } },
      items: [],
    };
    for (const name of ["ZR_STORE_TOTAL", "ZR_RETURNS", "ZR_STORE_TAX", "ZR_TEMPLATE"]) {
      const key = "PROG:" + name;
      const base = [
        "REPORT " + name.toLowerCase() + ".",
        "DATA amount TYPE i VALUE 10.",
        "DATA fee TYPE i VALUE 1.",
        "amount = amount + fee.",
        "WRITE amount.",
      ].join("\n");
      const maintenance = base.replace("VALUE 10.", "VALUE 12.");
      const next =
        name === "ZR_RETURNS"
          ? base.replace("WRITE amount.", "WRITE: / 'Returns', amount.")
          : name === "ZR_STORE_TAX"
            ? base.replace("VALUE 10.", "VALUE 15.")
            : base;
      objects.push({
        key,
        package: name === "ZR_TEMPLATE" ? "ZKST_TEMPLATE" : "ZKST_SD",
        versions: [
          { v: 1, source: base },
          { v: 2, source: maintenance, transport: change.id },
          { v: 3, source: next },
        ],
      });
      fork.set(key, 1);
      project[key] = 3;
      change.items.push({ key, v: 2, op: "modify" });
    }
    transports.push(change);
  }
  const idx = new LandscapeIndex({
    ...original.landscape,
    objects,
    transports,
    systems: [...original.landscape.systems, { ...prod, sid: target, role: "DEV", line: "N+1" }],
    state: { ...original.landscape.state, [target]: { objects: project, customizing: [] } },
  });
  return { idx, target, fork, baseline };
}

function source(ver: ObjectVersion | undefined) {
  if (!ver || ver.deleted) return null;
  if (!ver.files) return ver.source ?? null;
  const files = Object.entries(ver.files).filter(([name]) => name.endsWith(".abap"));
  return files.length === 1 ? (files[0]?.[1] ?? null) : null;
}

async function snapshot(tx: Tx, ws: string, line: RetrofitLine, lock = false) {
  const { idx, target, baseline } = line;
  if (lock)
    await tx
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, ws))
      .for("update");
  const query = tx
    .select({ ref: deployments.ref, system: deployments.system, rc: deployments.rc })
    .from(deployments)
    .where(
      and(
        eq(deployments.workspaceId, ws),
        eq(deployments.kind, "transport"),
        eq(deployments.status, "deployed"),
      ),
    );
  const deployed = await (lock ? query.for("share") : query);
  const reached = new Map<string, Set<string>>();
  const register = (ref: string, sid: string, rc: number | null) => {
    const s = idx.systems.get(sid);
    if (s?.line !== "N" || !["QAS", "PRD"].includes(s.role) || (rc !== 0 && rc !== 4)) return;
    const stages = reached.get(ref) ?? new Set<string>();
    stages.add(sid);
    reached.set(ref, stages);
  };
  for (const t of idx.transports.values())
    if (!baseline.has(t.id)) for (const [sid, imp] of Object.entries(t.imported)) register(t.id, sid, imp.rc);
  for (const d of deployed) register(d.ref, d.system, d.rc);
  const accepted = await tx
    .select()
    .from(retrofitItems)
    .where(and(eq(retrofitItems.workspaceId, ws), eq(retrofitItems.target, target)))
    .orderBy(asc(retrofitItems.mergedAt), asc(retrofitItems.id));
  const latest = new Map<string, (typeof accepted)[number]>();
  const predecessor = new Map<string, (typeof accepted)[number]>();
  for (const r of accepted) {
    const previous = latest.get(r.object);
    if (previous) predecessor.set(r.id, previous);
    // A superseded change left the project as the newer one made it.
    if (r.method !== "superseded") latest.set(r.object, r);
  }
  const overlay = new Map([...latest].flatMap(([key, r]) => (r.source === null ? [] : [[key, r.source]])));
  const projectRevision = digest(accepted.map((r) => r.id));
  const done = new Map(accepted.map((r) => [digest([r.change, r.object]), r]));
  const rows = [];
  const waiting = new Set<string>();
  for (const ref of [...reached.keys()].sort(idx.compareExport)) {
    const t = idx.transports.get(ref);
    if (t?.kind !== "transport") continue;
    const keys = new Set(t.items.map((i) => i.key));
    for (const c of t.customizing) keys.add("TABU:" + c.table + ":" + c.key);
    for (const key of keys) {
      const id = digest([ref, key]);
      const merged = done.get(id);
      const previous = merged ? predecessor.get(merged.id) : latest.get(key);
      const item = t.items.find((i) => i.key === key);
      const ver = idx.version(key, item?.v);
      const project = idx.version(key, idx.active(target).get(key));
      const base = idx.version(key, line.fork.get(key));
      const input: RetrofitInput = {
        key,
        package: idx.packageOf(key) ?? "",
        config: idx.landscape.config,
        base: previous ? previous.maintenance : source(base),
        maintenance: merged ? merged.maintenance : source(ver),
        project: previous ? previous.source : source(project),
      };
      const held = !merged && waiting.has(key);
      const superseded = Boolean(
        previous && !merged && reached.has(previous.change) && idx.compareExport(previous.change, ref) >= 0,
      );
      if (t.customizing.length || item?.op === "delete" || ver?.ddic)
        input.blocked = "Structural changes, deletions and customizing require manual review.";
      if (held) input.blocked = "Resolve the earlier transport for this object first.";
      else if (superseded) input.blocked = "An equal or later maintenance change was already applied.";
      else if (previous && !reached.has(previous.change))
        input.blocked =
          "A previously merged maintenance change was rolled back. Reconcile the project manually.";
      if (!merged) waiting.add(key);
      const tests = [ver, project, base].some(
        (v) =>
          v &&
          (v.attrs?.unitTests ||
            Object.keys(v.files ?? {}).some((f) => f.includes(".testclasses.")) ||
            /\bfor\s+testing\b/i.test(source(v) ?? "")),
      );
      if (tests && !line.runUnit && !held && !superseded)
        input.blocked = "ABAP Unit is required but no runner is connected.";
      const revision = digest([ws, target, ref, input, tests, projectRevision]);
      rows.push({
        id,
        ref,
        key,
        stages: [...(reached.get(ref) ?? [])],
        revision,
        input,
        merged,
        tests,
        held,
        superseded,
      });
    }
  }
  return { rows, overlay };
}

type Snapshot = Awaited<ReturnType<typeof snapshot>>;
type Row = Snapshot["rows"][number];
const hasSource = (input: RetrofitInput) => input.maintenance !== null && input.project !== null;
export type ResolveConflicts = (conflicts: Conflict[]) => Promise<RetrofitChoice[] | undefined>;
function summary(row: Row) {
  const { merged } = row;
  const plan = merged
    ? manualRetrofit(merged.note ? "Handled by hand: " + merged.note : "Merged into the project.")
    : planRetrofit(row.input);
  return {
    id: row.id,
    change: row.ref,
    key: row.key,
    stages: row.stages,
    revision: row.revision,
    kind: row.merged ? ("merged" as const) : plan.kind,
    reason: plan.reason,
    conflicts: plan.conflicts.length,
    mergedAt: merged?.mergedAt.toISOString() ?? null,
    // An earlier transport for the same object comes first. A newer one leaves nothing to edit.
    canResolve: !merged && !row.held,
    needsSource: !merged && !row.held && !row.superseded && hasSource(row.input),
  };
}
export async function retrofitQueue(db: Db, ws: string, line: RetrofitLine) {
  const { rows } = await withWorkspace(db, ws, (tx) => snapshot(tx, ws, line));
  return { target: line.target, items: rows.map(summary) };
}

function find(state: Snapshot, id: string, revision?: string) {
  const row = state.rows.find((r) => r.id === id);
  if (!row) throw new ServiceError(404, "Import is no longer in the queue.");
  if (revision && row.revision !== revision)
    throw new ServiceError(409, "The project changed. Refresh the preview.");
  return row;
}
async function preview(line: RetrofitLine, state: Snapshot, row: Row, resolve?: ResolveConflicts) {
  const { input, key, merged } = row;
  const { base, project, maintenance } = input;
  const view = {
    ...summary(row),
    base,
    project,
    maintenance,
    choices: [] as RetrofitChoice[],
    candidate: null as string | null,
  };
  if (merged) return { ...view, candidate: merged.source };
  let plan = planRetrofit(input);
  const manual = (reason: string) => ({
    ...view,
    kind: "manual" as const,
    reason,
    candidate: null,
    choices: [] as RetrofitChoice[],
    conflicts: 0,
  });
  if (plan.conflicts.length && resolve) {
    const choices = await resolve(plan.conflicts).catch(() => undefined);
    if (!choices || choices.length !== plan.conflicts.length)
      return manual("No safe resolution was returned. Review manually.");
    plan = planRetrofit(input, choices);
    view.choices = choices;
  }
  if (plan.candidate === null) return view;
  const problem = validateRetrofit(line.idx, line.target, state.overlay, key, plan.candidate);
  if (problem) return manual(problem);
  if (
    row.tests &&
    !(await line
      .runUnit?.({ key, target: line.target, source: plan.candidate, project: state.overlay })
      .catch(() => false))
  )
    return manual("ABAP Unit did not pass. Review manually.");
  return { ...view, kind: plan.kind, reason: plan.reason, candidate: plan.candidate };
}

export async function previewRetrofit(
  db: Db,
  ws: string,
  line: RetrofitLine,
  id: string,
  resolve?: ResolveConflicts,
) {
  const state = await withWorkspace(db, ws, (tx) => snapshot(tx, ws, line));
  return preview(line, state, find(state, id), resolve);
}

export async function mergeRetrofit(
  db: Db,
  ws: string,
  line: RetrofitLine,
  id: string,
  actor: ReturnType<typeof actorOf>,
  request: { revision: string; choices: RetrofitChoice[] },
) {
  const state = await withWorkspace(db, ws, (tx) => snapshot(tx, ws, line));
  const row = find(state, id, request.revision);
  if (row.merged) throw new ServiceError(409, "Already merged.");
  const checked = await preview(line, state, row, async () => request.choices);
  if (!checked.candidate || checked.kind === "manual") throw new ServiceError(409, checked.reason);
  const candidate = checked.candidate;
  const expected = planRetrofit(row.input).conflicts.length;
  if (expected !== request.choices.length) throw new ServiceError(409, "Review each conflict first.");
  return withWorkspace(db, ws, async (tx) => {
    const fresh = find(await snapshot(tx, ws, line, true), id, request.revision);
    if (fresh.merged || !fresh.input.maintenance) throw new ServiceError(409, "Refresh the project.");
    const method = expected ? "reviewed" : checked.kind;
    const [result] = await tx
      .insert(retrofitItems)
      .values({
        workspaceId: ws,
        target: line.target,
        change: row.ref,
        object: row.key,
        source: candidate,
        maintenance: fresh.input.maintenance,
        revision: row.revision,
        actor: actor.actorId,
        method,
      })
      .returning();
    if (!result) throw new Error("Project revision missing");
    await appendAudit(tx, ws, {
      ...actor,
      action: "retrofit.merged",
      subjectType: "retrofit",
      subjectId: result.id,
      data: {
        change: row.ref,
        key: row.key,
        target: line.target,
        method,
        revision: row.revision,
        hash: digest(candidate),
      },
    });
    return { id: result.id, mergedAt: result.mergedAt.toISOString() };
  });
}

/**
 * Records that a person dealt with a change the merge can't make: customizing, a deletion, a template,
 * or a conflict edited by hand. Later transports for the object then compare with this state.
 */
export async function resolveRetrofit(
  db: Db,
  ws: string,
  line: RetrofitLine,
  id: string,
  actor: ReturnType<typeof actorOf>,
  request: { revision: string; note: string; source?: string | undefined },
) {
  const state = await withWorkspace(db, ws, (tx) => snapshot(tx, ws, line));
  const row = find(state, id, request.revision);
  if (row.merged) throw new ServiceError(409, "Already merged.");
  if (row.held) throw new ServiceError(409, "Resolve the earlier transport for this object first.");
  const { project, maintenance } = row.input;
  const edited = !row.superseded && hasSource(row.input);
  if (edited !== (request.source !== undefined))
    throw new ServiceError(
      400,
      edited
        ? "Include the project source as it is after your work."
        : "This change has no single source to record.",
      "bad_request",
    );
  if (request.source !== undefined && request.source !== project) {
    const problem = validateRetrofit(line.idx, line.target, state.overlay, row.key, request.source);
    if (problem) throw new ServiceError(409, problem);
  }
  const method = row.superseded ? "superseded" : "manual";
  return withWorkspace(db, ws, async (tx) => {
    const fresh = find(await snapshot(tx, ws, line, true), id, request.revision);
    if (fresh.merged || fresh.held) throw new ServiceError(409, "Refresh the project.");
    const [result] = await tx
      .insert(retrofitItems)
      .values({
        workspaceId: ws,
        target: line.target,
        change: row.ref,
        object: row.key,
        source: request.source ?? project,
        maintenance,
        revision: row.revision,
        actor: actor.actorId,
        method,
        note: request.note,
      })
      .returning();
    if (!result) throw new Error("Project revision missing");
    await appendAudit(tx, ws, {
      ...actor,
      action: "retrofit.resolved",
      subjectType: "retrofit",
      subjectId: result.id,
      data: {
        change: row.ref,
        key: row.key,
        target: line.target,
        method,
        note: request.note,
        revision: row.revision,
        hash: result.source === null ? null : digest(result.source),
      },
    });
    return { id: result.id, mergedAt: result.mergedAt.toISOString() };
  });
}
