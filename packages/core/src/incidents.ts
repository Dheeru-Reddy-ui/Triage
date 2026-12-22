import { sourceOf } from "./abap/source";
import { objectRefs } from "./graph/where-used";
import { matchPattern, resolveConfig } from "./model/config";
import { type LandscapeIndex, objectName } from "./model/landscape";
import type { ChangeSet } from "./model/types";
import { testImpact } from "./test-impact";

export interface DeploymentEvidence {
  ref: string;
  releaseId: string;
  at: string;
  id: string;
}
export interface Symptom {
  program: string;
  line: number | null;
  code: string;
  at: string;
}
export interface Candidate extends DeploymentEvidence {
  object: string;
  line: number;
  votes: number;
  exact: boolean;
  minutes: number;
  reason: string;
}

function lines(idx: LandscapeIndex, key: string, v: number | undefined) {
  return sourceOf(idx.version(key, v))?.split(/\r?\n/) ?? [];
}
// Locate introduced or modified statements without returning source text in the incident feed.
function edits(before: string[], after: string[]) {
  const unchanged = new Map<string, number>();
  for (const s of before) unchanged.set(s.trim(), (unchanged.get(s.trim()) ?? 0) + 1);
  const changed: number[] = [];
  after.forEach((s, i) => {
    const key = s.trim(),
      count = unchanged.get(key) ?? 0;
    if (count) unchanged.set(key, count - 1);
    else if (key && !key.startsWith('"') && !key.startsWith("*")) changed.push(i + 1);
  });
  return changed;
}

export function rankCauses(
  idx: LandscapeIndex,
  system: string,
  events: DeploymentEvidence[],
  symptom: Symptom,
) {
  const time = Date.parse(symptom.at);
  const direct = objectName(
    symptom.program.includes(":") ? symptom.program : "PROG:" + symptom.program,
  ).toUpperCase();
  const consumers = new Set<string>();
  for (const [key, n] of idx.active(system))
    if (objectName(key).toUpperCase() === direct)
      for (const r of objectRefs(key, idx.version(key, n))) consumers.add(r.name);
  const options: Array<{ candidate: Candidate; scores: number[] }> = [];
  for (const event of events) {
    const minutes = Math.floor((time - Date.parse(event.at)) / 60000);
    if (minutes < 0 || minutes > 1440) continue;
    const t = idx.transports.get(event.ref);
    if (!t) continue;
    for (const i of t.items) {
      const name = objectName(i.key).toUpperCase();
      const same = name === direct;
      if (!same && !consumers.has(name)) continue;
      const old = idx.active(system).get(i.key);
      const prior =
        old === i.v
          ? idx.objects
              .get(i.key)
              ?.versions.filter((v) => v.v < (i.v ?? 0))
              .sort((a, b) => b.v - a.v)[0]?.v
          : old;
      const after = lines(idx, i.key, i.v);
      const changed = edits(lines(idx, i.key, prior), after);
      if (!changed.length) continue;
      const exact = Boolean(same && symptom.line && changed.includes(symptom.line));
      const line = changed.reduce((a, b) =>
        symptom.line && Math.abs(b - symptom.line) < Math.abs(a - symptom.line) ? b : a,
      );
      const locality = same ? 1 : 0,
        proximity = symptom.line && same ? 1 / (1 + Math.abs(symptom.line - line)) : 0;
      const recent = 1 - minutes / 1440;
      const semantic = /ZERO|DIVIDE/.test(symptom.code) && after[line - 1]?.includes("/") ? 1 : 0;
      options.push({
        candidate: {
          ...event,
          minutes,
          object: i.key,
          line,
          exact,
          votes: 0,
          reason: exact ? "Changed line matches the dump" : same ? "Changed program" : "Changed dependency",
        },
        scores: [
          locality * 3 + proximity * 5 + recent,
          locality + proximity * 3 + recent * 2 + semantic,
          locality * 2 + proximity + semantic * 2 + recent,
        ],
      });
    }
  }
  // Independent location, time-weighted and symptom-weighted rankings. Deterministic tie breaks.
  for (let pass = 0; pass < 3; pass++) {
    const winner = [...options].sort(
      (a, b) =>
        (b.scores[pass] ?? 0) - (a.scores[pass] ?? 0) || a.candidate.ref.localeCompare(b.candidate.ref),
    )[0];
    if (winner) winner.candidate.votes++;
  }
  return options
    .map((o) => o.candidate)
    .sort(
      (a, b) =>
        b.votes - a.votes ||
        Number(b.exact) - Number(a.exact) ||
        a.minutes - b.minutes ||
        a.ref.localeCompare(b.ref),
    )
    .slice(0, 5);
}

export function riskFeatures(
  idx: LandscapeIndex,
  t: ChangeSet,
  target: string,
  levels: string[],
  now: number,
) {
  const keys = new Set(t.items.map((i) => i.key));
  const active = idx.active(target);
  const prior = idx.landscape.transports.filter(
    (c) => c.id !== t.id && c.exportedAt && t.exportedAt && c.exportedAt < t.exportedAt,
  );
  const history = prior.filter((c) => c.items.some((i) => keys.has(i.key)));
  const features: Record<string, number> = {
    nf: t.items.length,
    la: 0,
    ld: 0,
    lt: 0,
    clas: 0,
    prog: 0,
    fugr: 0,
    intf: 0,
    test_files: 0,
    new_files: 0,
    exp: prior.filter((c) => c.author === t.author).length,
    nuc: history.reduce((n, c) => n + c.items.filter((i) => keys.has(i.key)).length, 0),
    ndev: new Set(history.map((c) => c.author)).size,
    entropy: 0,
  };
  const sizes: number[] = [];
  const consumers = new Map<string, Set<string>>();
  for (const item of t.items) {
    const v = idx.version(item.key, item.v);
    const before = lines(idx, item.key, active.get(item.key));
    const after = lines(idx, item.key, item.v);
    const added = edits(before, after).length,
      deleted = edits(after, before).length;
    sizes.push(added + deleted);
    features.la = (features.la ?? 0) + added;
    features.ld = (features.ld ?? 0) + deleted;
    features.lt = (features.lt ?? 0) + before.length;
    const kind = item.key.slice(0, 4).toLowerCase();
    if (["prog", "clas", "fugr", "intf"].includes(kind)) features[kind] = (features[kind] ?? 0) + 1;
    if (!active.has(item.key)) features.new_files = (features.new_files ?? 0) + 1;
    if (Object.keys(v?.files ?? {}).some((f) => f.includes(".testclasses.")))
      features.test_files = (features.test_files ?? 0) + 1;
    consumers.set(objectName(item.key), new Set(objectRefs(item.key, v).map((r) => r.name)));
  }
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total && sizes.length > 1)
    features.entropy =
      sizes.reduce((s, x) => (x ? s - (x / total) * Math.log2(x / total) : s), 0) / Math.log2(sizes.length);
  let depth = 0;
  for (const root of consumers.keys()) {
    const distance = new Map([[root, 0]]);
    for (const [name, d] of distance)
      for (const child of consumers.get(name) ?? [])
        if (consumers.has(child) && !distance.has(child)) {
          distance.set(child, d + 1);
          depth = Math.max(depth, d + 1);
        }
  }
  const impact = testImpact(idx, [t], target);
  const selected = new Set(impact.tests.map((test) => test.path[0]));
  const config = resolveConfig(idx.landscape.config);
  const prd = Object.entries(t.imported).find(([sid]) => idx.systems.get(sid)?.role === "PRD")?.[1]?.at;
  const context = {
    ddic: t.items.filter((i) => /^(TABL|DTEL|DOMA|TTYP):/.test(i.key)).length,
    critical: t.items.filter(
      (i) =>
        config.criticalTables.has(objectName(i.key).toUpperCase()) ||
        config.criticalObjects.some(
          (r) => matchPattern(r.pattern, i.key) || matchPattern(r.pattern, objectName(i.key)),
        ),
    ).length,
    depth,
    level: levels.sort().at(-1) ?? null,
    coverage: keys.size ? [...keys].filter((k) => selected.has(k)).length / keys.size : 0,
    hoursToProduction: t.exportedAt
      ? Math.max(0, Math.floor(((prd ? Date.parse(prd) : now) - Date.parse(t.exportedAt)) / 3600000))
      : null,
  };
  return { features, context };
}
