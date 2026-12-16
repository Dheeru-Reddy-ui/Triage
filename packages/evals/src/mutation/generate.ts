import { join } from "node:path";
import type { ChangeSet, Landscape, ObjectVersion, RepoObject } from "@triage/core";
import { cloneDir, hydrate, loadAbapCatalog, loadSources } from "@triage/ingest";
import { prng } from "../run/stats";
import type { ResolvedScenario } from "../scenario/load";
import { DEPENDENCY_REF, type Mutation, OPERATORS, type OpId } from "./operators";
import { Snapshot, type SnapshotObject } from "./snapshot";

/**
 * Set M (plan E.2): mutations of real open-source ABAP at each repository's HEAD. Every case is the
 * repository's objects active at version 1 in a clean DEV/QAS/PRD line, plus one transport that
 * carries the mutation, reviewed against PRD. Nothing else is in flight, so a finding can only
 * come from the mutation. Cases are rebuilt from the pinned repositories and a seed; no source and
 * no generated credential is stored.
 */

export const M_SEED = 20261216;
export const M_PER_OPERATOR = 75;

export const OP_CODE: Record<OpId, string> = {
  delete_called_method: "B01",
  change_signature: "B02",
  drop_read_field: "B03",
  shrink_data_element: "B04",
  delete_referenced_object: "B05",
  unimported_dependency: "B06",
  downgrade: "B07",
  select_in_loop: "B08",
  hardcoded_secret: "B09",
  dynamic_where: "B10",
  breakpoint: "B11a",
  commit_in_loop: "B11b",
  rename_local: "H1",
  add_comments: "H2",
  reformat: "H3",
  add_unused_method: "H4",
};

const SYSTEMS: Landscape["systems"] = [
  {
    sid: "K4D",
    role: "DEV",
    client: "100",
    line: "N",
    components: { SAP_BASIS: "758 SP02", S4CORE: "108 SP02" },
  },
  {
    sid: "K4Q",
    role: "QAS",
    client: "200",
    line: "N",
    components: { SAP_BASIS: "758 SP02", S4CORE: "108 SP02" },
  },
  {
    sid: "K4P",
    role: "PRD",
    client: "300",
    line: "N",
    components: { SAP_BASIS: "758 SP02", S4CORE: "108 SP02" },
  },
];

/** Loads every repository's HEAD objects from the catalog and the clones (plan P2's `pnpm ingest`). */
export async function loadSnapshots(root: string): Promise<Snapshot[]> {
  const cat = loadAbapCatalog(root);
  const head = cat.state.K4D?.objects ?? {};
  const objects = structuredClone(cat.objects.filter((o) => head[o.key] !== undefined));
  const L: Landscape = { systems: [], objects, transports: [], state: {}, config: {} };
  const repos: Record<string, string> = {};
  for (const s of loadSources(join(root, "data", "sources.json")).sources)
    if (s.kind === "abapgit") repos[s.id] = cloneDir(s, root);
  await hydrate(L, repos, Object.entries(head));
  const byRepo = new Map<string, SnapshotObject[]>();
  for (const o of objects) {
    const ver = o.versions.find((v) => v.v === head[o.key]);
    const repo = (ver?.meta as { repo?: string } | undefined)?.repo;
    if (!ver || !repo || ver.deleted || !ver.files) continue;
    const list = byRepo.get(repo) ?? [];
    list.push({
      key: o.key,
      type: o.key.slice(0, 4),
      name: o.key.slice(5),
      package: o.package,
      version: { ...ver, v: 1, transport: undefined },
    });
    byRepo.set(repo, list);
  }
  return [...byRepo].sort(([a], [b]) => a.localeCompare(b)).map(([repo, list]) => new Snapshot(repo, list));
}

function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function shuffled<T>(items: T[], rnd: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

export interface MutationCase {
  scenario: ResolvedScenario;
  mutation: Mutation;
  repo: string;
}

export interface GenerateReport {
  op: OpId;
  sites: Record<string, number>;
  tried: number;
  built: number;
}

/**
 * Picks sites for every operator round-robin across repositories (so abapGit's size doesn't
 * drown out the smaller code bases) and builds up to `perOperator` cases each.
 */
export function generateM(
  snapshots: Snapshot[],
  opts: { perOperator?: number; seed?: number; ops?: OpId[] } = {},
): { cases: MutationCase[]; report: GenerateReport[] } {
  const perOp = opts.perOperator ?? M_PER_OPERATOR;
  const seed = opts.seed ?? M_SEED;
  const cases: MutationCase[] = [];
  const report: GenerateReport[] = [];
  let serial = 0;
  for (const op of opts.ops ?? (Object.keys(OPERATORS) as OpId[])) {
    const operator = OPERATORS[op];
    const queues = snapshots.map((snap) => ({
      snap,
      sites: shuffled(operator.sites(snap), prng(seed ^ hashOf(`${op}|${snap.repo}`))),
    }));
    const rep: GenerateReport = {
      op,
      sites: Object.fromEntries(queues.map((q) => [q.snap.repo, q.sites.length])),
      tried: 0,
      built: 0,
    };
    let built = 0;
    while (built < perOp && queues.some((q) => q.sites.length > 0)) {
      for (const q of queues) {
        if (built >= perOp) break;
        const site = q.sites.shift();
        if (!site) continue;
        rep.tried++;
        const n = built + 1;
        const rnd = prng(seed ^ hashOf(`${op}|${q.snap.repo}|${site.object}|${site.at}`));
        const m = operator.apply(q.snap, site, rnd);
        if (!m) continue;
        built++;
        serial++;
        cases.push({
          scenario: scenarioOf(q.snap, m, `M-${OP_CODE[op]}-${String(n).padStart(3, "0")}`, serial),
          mutation: m,
          repo: q.snap.repo,
        });
      }
    }
    rep.built = built;
    report.push(rep);
  }
  return { cases, report };
}

const tid = (n: number) => `K4DK${String(960000 + n).padStart(6, "0")}`;

function transport(id: string, task: string, items: ChangeSet["items"], text: string, at: string): ChangeSet {
  return {
    id,
    kind: "transport",
    description: text,
    ticket: `MUT-${Number(id.slice(4)) - 960000}`,
    author: "MUTATOR",
    status: "released",
    tasks: [{ id: task, owner: "MUTATOR", status: "released" }],
    exportedAt: at,
    sourceSystem: "K4D",
    sourceComponents: { SAP_BASIS: "758 SP02", S4CORE: "108 SP02" },
    items,
    customizing: [],
    imported: {},
    attributes: {},
  };
}

function scenarioOf(snap: Snapshot, m: Mutation, id: string, serial: number): ResolvedScenario {
  const change = tid(serial * 3);
  const depId = tid(serial * 3 + 1);
  const newerId = tid(serial * 3 + 2);
  const extra = new Map<string, ObjectVersion[]>();
  const add = (key: string, ver: ObjectVersion) => extra.set(key, [...(extra.get(key) ?? []), ver]);
  const items: ChangeSet["items"] = [];
  const transports: ChangeSet[] = [];

  for (const c of m.changes) {
    if (c.deleted) {
      items.push({ key: c.key, op: "delete" });
      continue;
    }
    if (c.version) {
      add(c.key, { ...c.version, v: 2, transport: change });
      items.push({ key: c.key, op: "modify", v: 2 });
    }
  }
  transports.push(
    transport(change, `${change}T`, items, `Mutation ${m.op}: ${m.site.object}`, "2026-12-15T10:00:00Z"),
  );

  if (m.dependency) {
    const depItems: ChangeSet["items"] = [];
    for (const d of m.dependency)
      if (d.version) {
        add(d.key, { ...d.version, v: 2, transport: depId });
        depItems.push({ key: d.key, op: "modify", v: 2 });
      }
    // Exported after the change: in queue order the change goes first, without its dependency.
    transports.push(
      transport(depId, `${depId}T`, depItems, `Dependency for ${m.site.object}`, "2026-12-15T12:00:00Z"),
    );
  }
  if (m.newer) {
    add(m.newer.key, { ...m.newer.version, v: 3, transport: newerId });
    const t = transport(
      newerId,
      `${newerId}T`,
      [{ key: m.newer.key, op: "modify", v: 3 }],
      `Newer ${m.newer.key}`,
      "2026-12-14T08:00:00Z",
    );
    t.imported = Object.fromEntries(SYSTEMS.map((s) => [s.sid, { rc: 0, at: "2026-12-14T09:00:00Z" }]));
    transports.push(t);
  }

  const objects: RepoObject[] = [...snap.objects.values()].map((o) => {
    const more = extra.get(o.key);
    return { key: o.key, package: o.package, versions: more ? [o.version, ...more] : [o.version] };
  });

  const replaceRef = (ref: string | undefined) => (ref === DEPENDENCY_REF ? depId : ref);
  const expected = {
    ...m.expected,
    findings: m.expected.findings.map((f) => ({ ...f, ref: replaceRef(f.ref) })),
  };
  const landscape: Landscape = {
    systems: SYSTEMS,
    objects,
    transports,
    state: Object.fromEntries(SYSTEMS.map((s) => [s.sid, { all: 1, objects: {}, customizing: [] }])),
    config: {},
  };
  return {
    kind: "scenario",
    id,
    title: m.describe,
    module: "gate",
    origin: "mutation",
    class: m.op,
    tags: ["mutation", OPERATORS[m.op].kind, m.op, `repo:${snap.repo}`],
    landscape: landscape as ResolvedScenario["landscape"],
    review: { change, target: "K4P" },
    expected: expected as ResolvedScenario["expected"],
    activeVersions: {},
  };
}
