import {
  abapVersion,
  type CheckOptions,
  type CleanCoreCatalog,
  type CleanCoreLevel,
  checkFiles,
  checkPatch,
  errorNamespaceFor,
  FIELD_MAPS,
  type LevelReason,
  type ObjectCleanCore,
  type ObjectVersion,
  objectCleanCore,
  resolveConfig,
  ruleFix,
  type WorkspaceFile,
} from "@triage/core";
import { applyEdits } from "../mutation/abap";
import { bodiesOf, bodyAt, HARMLESS, insertAt, OPERATORS, type Site } from "../mutation/operators";
import type { Snapshot } from "../mutation/snapshot";
import { type Proportion, prng, wilson } from "../run/stats";

/**
 * Clean-core evaluation (plan P10, E.2 operator 12). Every label comes from construction, never
 * from running the advisor:
 *  - operator 12 inserts a write to an SAP table, or a use of a non-released SAP object into an
 *    object marked ABAP for Cloud Development: the object is Level D, and the inserted use is
 *    Level D for that reason, on the inserted line;
 *  - level probes insert one use of an SAP object whose repository state fixes the level (released
 *    A, classic API B, not to be released C, no API D, and released in an ABAP Cloud object A);
 *  - the harmless operators H1–H4 must leave an object's level and the SAP objects it uses alone;
 *  - rule patches: a read of an SAP table the rules map is inserted, the rule rewrites it, and the
 *    patch counts when abaplint finds nothing new in the repository and the read is gone.
 */

export const CC_SEED = 20261219;
export const CC_PER_VARIANT = 60;
export const CC_PER_PROBE = 20;
export const CC_PATCHES_PER_TABLE = 20;

/** Operator 12's two kinds of Level D (E.2). */
export const OP12 = ["write_sap_table", "cloud_not_released"] as const;
/** Level probes: one use of an SAP object whose state fixes its level. */
export const PROBES = ["probe_A", "probe_B", "probe_C", "probe_D", "probe_cloud_A"] as const;
export type Variant = (typeof OP12)[number] | (typeof PROBES)[number];
type Probe = (typeof PROBES)[number];

/** The level each repository state means (plan P10, ATC's levels), for the states probes use. */
const PROBE_STATE: Record<Probe, { state: string; level: CleanCoreLevel; cloud: boolean }> = {
  probe_A: { state: "released", level: "A", cloud: false },
  probe_B: { state: "classicAPI", level: "B", cloud: false },
  probe_C: { state: "notToBeReleased", level: "C", cloud: false },
  probe_D: { state: "noAPI", level: "D", cloud: false },
  probe_cloud_A: { state: "released", level: "A", cloud: true },
};

/** Repository objects a probe can declare a variable with, by state: `DTEL:X`, `CLAS:X`, `INTF:X`. */
export type ProbePool = Record<string, string[]>;

/**
 * ABAP's built-in and generic types: `TYPE datn` names the built-in type even where a data element
 * DATN exists, so a probe never declares with one of these names.
 */
const BUILT_IN = new Set(
  "STRING XSTRING INT1 INT2 INT4 INT8 DECFLOAT DECFLOAT16 DECFLOAT34 UTCLONG DATN TIMN DATA SIMPLE CLIKE CSEQUENCE NUMERIC XSEQUENCE OBJECT TABLE INDEX".split(
    " ",
  ),
);

/**
 * Probe candidates from the repository's raw records: data elements, classes and interfaces with a
 * plain name, by the state `catalog.get` resolves for them. Deprecated objects are left out: their
 * level depends on their successors.
 */
export function probePool(records: ReadonlyArray<{ key: string }>, catalog: CleanCoreCatalog): ProbePool {
  const pool: ProbePool = {};
  const seen = new Set<string>();
  for (const r of records) {
    if (seen.has(r.key) || !/^(DTEL|CLAS|INTF):[A-Z][A-Z0-9_]{3,29}$/.test(r.key)) continue;
    if (BUILT_IN.has(r.key.slice(5))) continue;
    seen.add(r.key);
    const e = catalog.get(r.key);
    if (!e) continue;
    const list = pool[e.state] ?? [];
    list.push(r.key);
    pool[e.state] = list;
  }
  for (const list of Object.values(pool)) list.sort();
  return pool;
}

export interface LevelCase {
  id: string;
  repo: string;
  variant: Variant;
  object: string;
  site: string;
  version: ObjectVersion;
  expected: {
    level: CleanCoreLevel;
    use: { object: string; reason: LevelReason; file: string; line: number };
  };
  /**
   * A probe's label is the inserted use's level alone: the object's own level also depends on what
   * it used before, which only the advisor knows. Operator 12's Level D settles the object's level.
   */
  probe: boolean;
}

export interface LevelResult {
  id: string;
  repo: string;
  variant: Variant;
  object: string;
  expected: LevelCase["expected"];
  level: CleanCoreLevel | null;
  /** The inserted use, as the advisor reports it, if it reports it at all. */
  found?: { level: CleanCoreLevel; reason: LevelReason; file?: string | undefined; line: number } | undefined;
  correct: boolean;
}

export interface InvarianceResult {
  id: string;
  repo: string;
  op: string;
  object: string;
  before: CleanCoreLevel | null;
  after: CleanCoreLevel | null;
  sameUses: boolean;
  correct: boolean;
}

export interface PatchResult {
  id: string;
  repo: string;
  table: string;
  object: string;
  status: "verified" | "rejected" | "declined" | "not_found";
  reason?: string | undefined;
  newIssues?: number | undefined;
  /**
   * For a patch the product would show: a fresh abaplint run over the whole repository before and
   * after it, apart from the product's incremental check. `newIssues` counts what only the patch has.
   */
  recheck?: { passed: boolean; newIssues: number } | undefined;
}

/** Writes to SAP tables, as a developer writes them: the table, then the statement. */
const WRITES: Array<{ table: string; stmt: (tag: string) => string }> = [
  { table: "TADIR", stmt: (t) => `UPDATE tadir SET devclass = '$TMP' WHERE obj_name = '${t}'.` },
  { table: "T100", stmt: (t) => `DELETE FROM t100 WHERE arbgb = '${t}'.` },
  { table: "TSTC", stmt: (t) => `UPDATE tstc SET pgmna = '${t}' WHERE tcode = '${t}'.` },
  { table: "BSEG", stmt: (t) => `UPDATE bseg SET sgtxt = '${t}' WHERE belnr = '0000000001'.` },
  { table: "MARA", stmt: (t) => `DELETE FROM mara WHERE matnr = '${t}'.` },
  { table: "USR02", stmt: (t) => `UPDATE usr02 SET uflag = 0 WHERE bname = '${t}'.` },
];

/** Uses of SAP objects that aren't released APIs, for an ABAP Cloud object. */
const CLOUD_USES: Array<{ object: string; lines: (v: string) => string[] }> = [
  {
    object: "TABL:BSEG",
    lines: (v) => [`SELECT SINGLE belnr FROM bseg WHERE bukrs = '1000' INTO @DATA(${v}).`],
  },
  {
    object: "TABL:MARA",
    lines: (v) => [`SELECT SINGLE matnr FROM mara WHERE matnr = 'X' INTO @DATA(${v}).`],
  },
  {
    object: "TABL:T001",
    lines: (v) => [`SELECT SINGLE butxt FROM t001 WHERE bukrs = '1000' INTO @DATA(${v}).`],
  },
];

const VAR = "lv_triage_cc";
const TAG = "ZTRIAGE_CC";

function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function shuffled<T>(items: readonly T[], rnd: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

function withText(snap: Snapshot, key: string, text: string, attrs?: Record<string, unknown>): ObjectVersion {
  const o = snap.get(key);
  const file = snap.mainFile(key);
  if (!o || !file) throw new Error(`${key} has no main source`);
  return {
    ...o.version,
    files: { ...o.version.files, [file]: text },
    ...(attrs ? { attrs: { ...o.version.attrs, ...attrs } } : {}),
    meta: { repo: snap.repo, mutation: "clean_core" },
  };
}

/** Inserts `lines` at the first statement of a body, or nothing when the body has no clean spot. */
function insert(snap: Snapshot, site: Site, lines: string[]): { text: string; row: number } | undefined {
  const at = bodyAt(snap, site);
  const spot = at && insertAt(at.src, at.body);
  if (!at || !spot) return undefined;
  if (at.src.text.toLowerCase().includes(VAR)) return undefined;
  const { text } = applyEdits(at.src, [{ before: spot.row, lines: lines.map((l) => `${spot.indent}${l}`) }]);
  return { text, row: spot.row };
}

const PREFIX: Record<Variant, string> = {
  write_sap_table: "CC-W",
  cloud_not_released: "CC-C",
  probe_A: "CC-PA",
  probe_B: "CC-PB",
  probe_C: "CC-PC",
  probe_D: "CC-PD",
  probe_cloud_A: "CC-PCA",
};

/**
 * Operator 12's cases, and the level probes when a pool is given: per variant, sites spread over
 * the repositories round-robin, one case per object.
 */
export function levelCases(
  snaps: readonly Snapshot[],
  per = CC_PER_VARIANT,
  seed = CC_SEED,
  pool?: ProbePool,
  perProbe = CC_PER_PROBE,
): LevelCase[] {
  const out: LevelCase[] = [];
  for (const variant of [...OP12, ...(pool ? PROBES : [])] as Variant[]) {
    const probe = variant.startsWith("probe_") ? PROBE_STATE[variant as Probe] : undefined;
    const candidates = probe ? (pool?.[probe.state] ?? []) : [];
    if (probe && candidates.length === 0) continue;
    const limit = probe ? perProbe : per;
    const queues = snaps.map((snap) => ({
      snap,
      sites: shuffled(bodiesOf(snap), prng(seed ^ hashOf(`${variant}|${snap.repo}`))),
      rnd: prng(seed ^ hashOf(`${variant}|${snap.repo}|pick`)),
      used: new Set<string>(),
    }));
    let n = 0;
    while (n < limit && queues.some((q) => q.sites.length > 0)) {
      for (const q of queues) {
        if (n >= limit) break;
        const site = q.sites.shift();
        if (!site || q.used.has(site.object)) continue;
        const file = q.snap.mainFile(site.object);
        const base = q.snap.get(site.object)?.version;
        if (!file || !base) continue;
        let lines: string[];
        let use: Omit<LevelCase["expected"]["use"], "line">;
        let level: CleanCoreLevel = "D";
        let cloud = false;
        if (probe) {
          // Outside ABAP Cloud, probes keep to objects that aren't ABAP Cloud already.
          if (!probe.cloud && base.attrs?.languageVersion === "cloud") continue;
          const key = candidates[Math.floor(q.rnd() * candidates.length)] as string;
          const name = key.slice(5).toLowerCase();
          lines = [
            key.startsWith("DTEL:") ? `DATA ${VAR} TYPE ${name}.` : `DATA ${VAR} TYPE REF TO ${name}.`,
          ];
          use = { object: key, reason: "released", file };
          level = probe.level;
          cloud = probe.cloud;
        } else if (variant === "write_sap_table") {
          const w = WRITES[Math.floor(q.rnd() * WRITES.length)] as (typeof WRITES)[number];
          lines = [w.stmt(TAG)];
          use = { object: `TABL:${w.table}`, reason: "writes_sap_table", file };
        } else {
          const u = CLOUD_USES[Math.floor(q.rnd() * CLOUD_USES.length)] as (typeof CLOUD_USES)[number];
          lines = u.lines(VAR);
          use = { object: u.object, reason: "not_released_in_cloud", file };
          cloud = true;
        }
        const ins = insert(q.snap, site, lines);
        if (!ins) continue;
        q.used.add(site.object);
        out.push({
          id: `${PREFIX[variant]}-${String(++n).padStart(3, "0")}`,
          repo: q.snap.repo,
          variant,
          object: site.object,
          site: site.at,
          version: withText(q.snap, site.object, ins.text, cloud ? { languageVersion: "cloud" } : undefined),
          expected: { level, use: { ...use, line: ins.row } },
          probe: probe !== undefined,
        });
      }
    }
  }
  return out;
}

export function scoreLevel(c: LevelCase, catalog: CleanCoreCatalog): LevelResult {
  const customer = resolveConfig(undefined).customerNamespace;
  const r = objectCleanCore(c.object, c.version, { catalog, customer });
  const e = c.expected.use;
  const hit = r.uses.find(
    (u) =>
      u.object === e.object &&
      (u.file ?? e.file) === e.file &&
      (e.reason === "writes_sap_table" ? u.write === true : !u.write),
  );
  // The use is reported once per object with its first line: the inserted line comes first in
  // the method, but an earlier use elsewhere in the file may already have named the same object.
  const lineOk = hit !== undefined && (hit.line === e.line || hit.count > 1);
  // A probe names its object's level only; operator 12 also names the reason for Level D.
  const useOk =
    hit !== undefined && hit.level === c.expected.level && (c.probe || hit.reason === e.reason) && lineOk;
  return {
    id: c.id,
    repo: c.repo,
    variant: c.variant,
    object: c.object,
    expected: c.expected,
    level: r.level,
    ...(hit ? { found: { level: hit.level, reason: hit.reason, file: hit.file, line: hit.line } } : {}),
    correct: useOk && (c.probe || r.level === c.expected.level),
  };
}

const usesOf = (r: ObjectCleanCore) =>
  r.uses
    .map((u) => `${u.object}|${u.write ? "w" : "r"}|${u.level}`)
    .sort()
    .join(",");

/** H1–H4 on `per` sites each: the level and the SAP objects used must not move. */
export function invariance(
  snaps: readonly Snapshot[],
  catalog: CleanCoreCatalog,
  per = 40,
  seed = CC_SEED,
): InvarianceResult[] {
  const customer = resolveConfig(undefined).customerNamespace;
  const out: InvarianceResult[] = [];
  for (const op of HARMLESS) {
    const operator = OPERATORS[op];
    const queues = snaps.map((snap) => ({
      snap,
      sites: shuffled(operator.sites(snap), prng(seed ^ hashOf(`${op}|${snap.repo}`))),
      rnd: prng(seed ^ hashOf(`${op}|${snap.repo}|apply`)),
    }));
    let n = 0;
    while (n < per && queues.some((q) => q.sites.length > 0)) {
      for (const q of queues) {
        if (n >= per) break;
        const site = q.sites.shift();
        if (!site) continue;
        const m = operator.apply(q.snap, site, q.rnd);
        const changed = m?.changes[0];
        const base = changed && q.snap.get(changed.key)?.version;
        if (!m || !changed?.version || !base) continue;
        n++;
        const before = objectCleanCore(changed.key, base, { catalog, customer });
        const after = objectCleanCore(changed.key, changed.version, { catalog, customer });
        const sameUses = usesOf(before) === usesOf(after);
        out.push({
          id: `CC-H-${op}-${String(n).padStart(3, "0")}`,
          repo: q.snap.repo,
          op,
          object: changed.key,
          before: before.level,
          after: after.level,
          sameUses,
          correct: before.level === after.level && sameUses,
        });
      }
    }
  }
  return out;
}

/** The repository as abaplint checks it: every file of every object. */
function filesOf(snap: Snapshot, key: string, version: ObjectVersion): WorkspaceFile[] {
  const out: WorkspaceFile[] = [];
  for (const o of snap.objects.values()) {
    const files = o.key === key ? version.files : o.version.files;
    for (const [name, content] of Object.entries(files ?? {}))
      out.push({ name, content, key: o.key, rowOffset: 0 });
  }
  return out;
}

/**
 * Rule patches: per mapped table, `per` reads inserted into real methods, each rewritten by the rule
 * and checked with abaplint against the whole repository. Cases are built first and checked one
 * repository at a time, so abaplint's workspace of a repository is built once.
 */
export function patchCases(
  snaps: readonly Snapshot[],
  catalog: CleanCoreCatalog,
  per = CC_PATCHES_PER_TABLE,
  seed = CC_SEED,
): PatchResult[] {
  const customer = resolveConfig(undefined).customerNamespace;
  const opts: CheckOptions = {
    version: abapVersion({ SAP_BASIS: "758 SP02" }),
    errorNamespace: errorNamespaceFor(customer),
  };
  const built: Array<{
    id: string;
    snap: Snapshot;
    table: string;
    object: string;
    file: string;
    text: string;
  }> = [];
  for (const table of Object.keys(FIELD_MAPS)) {
    const map = FIELD_MAPS[table] as (typeof FIELD_MAPS)[string];
    const cols = Object.keys(map.fields);
    const name = table.slice(5).toLowerCase();
    const queues = snaps.map((snap) => ({
      snap,
      sites: shuffled(bodiesOf(snap), prng(seed ^ hashOf(`patch|${table}|${snap.repo}`))),
      rnd: prng(seed ^ hashOf(`patch|${table}|${snap.repo}|cols`)),
      used: new Set<string>(),
    }));
    let n = 0;
    while (n < per && queues.some((q) => q.sites.length > 0)) {
      for (const q of queues) {
        if (n >= per) break;
        const site = q.sites.shift();
        if (!site || q.used.has(site.object)) continue;
        const a = cols[Math.floor(q.rnd() * cols.length)] as string;
        const b = cols[Math.floor(q.rnd() * cols.length)] as string;
        const picked = (a === b ? [a] : [a, b]).map((c) => c.toLowerCase());
        const read =
          q.rnd() < 0.5
            ? [
                `SELECT SINGLE ${picked.join(", ")} FROM ${name}`,
                `  WHERE ${picked[0]} = 'X'`,
                `  INTO @DATA(${VAR}).`,
              ]
            : [
                `SELECT ${picked.join(", ")} FROM ${name}`,
                `  WHERE ${picked[0]} = 'X'`,
                `  INTO TABLE @DATA(${VAR}) UP TO 10 ROWS.`,
              ];
        const ins = insert(q.snap, site, read);
        const file = q.snap.mainFile(site.object);
        if (!ins || !file) continue;
        q.used.add(site.object);
        built.push({
          id: `CC-P-${name}-${String(++n).padStart(3, "0")}`,
          snap: q.snap,
          table,
          object: site.object,
          file,
          text: ins.text,
        });
      }
    }
  }
  const out: PatchResult[] = [];
  for (const c of [...built].sort(
    (x, y) => x.snap.repo.localeCompare(y.snap.repo) || x.id.localeCompare(y.id),
  )) {
    const base = { id: c.id, repo: c.snap.repo, table: c.table, object: c.object };
    const version = withText(c.snap, c.object, c.text);
    const graded = objectCleanCore(c.object, version, { catalog, customer });
    if (!graded.uses.some((u) => u.object === c.table && !u.write)) {
      out.push({ ...base, status: "not_found" });
      continue;
    }
    // The rule rewrites every read of the table in the file, or declines.
    const fix = ruleFix(c.text, c.table);
    if ("declined" in fix) {
      out.push({ ...base, status: "declined", reason: fix.declined });
      continue;
    }
    const before = filesOf(c.snap, c.object, version);
    const check = checkPatch(before, c.object, c.file, fix.after, opts);
    const fixed = withText(c.snap, c.object, fix.after);
    const patched = objectCleanCore(c.object, fixed, { catalog, customer });
    const gone = !patched.uses.some((u) => u.object === c.table);
    const shown = check.passed && gone;
    out.push({
      ...base,
      status: shown ? "verified" : "rejected",
      ...(check.passed ? (gone ? {} : { reason: "the read is still there" }) : { reason: check.reason }),
      ...(check.newIssues.length ? { newIssues: check.newIssues.length } : {}),
      ...(shown ? { recheck: recheck(before, filesOf(c.snap, c.object, fixed), opts) } : {}),
    });
  }
  return out.sort((x, y) => x.id.localeCompare(y.id));
}

/** What a fresh abaplint run finds after a patch that it doesn't find before it. */
function recheck(
  before: readonly WorkspaceFile[],
  after: readonly WorkspaceFile[],
  opts: CheckOptions,
): { passed: boolean; newIssues: number } {
  const had = new Set(checkFiles(before, opts).map((i) => i.fingerprint));
  const fresh = checkFiles(after, opts).filter((i) => !had.has(i.fingerprint));
  return { passed: fresh.length === 0, newIssues: fresh.length };
}

export interface CleanCoreMetrics {
  /** Operator 12 and G's labels together: plan P10's "level correct". */
  levelCorrect: Proportion;
  op12: Proportion;
  /** Level probes, A to D and A in ABAP Cloud, scored on the inserted use. */
  probes: Proportion;
  byVariant: Record<Variant, Proportion>;
  gold: Proportion;
  invariance: Proportion;
  /** Rule patches the product's check accepts, so would show, of those the rule wrote. */
  patchVerified: Proportion;
  /** Plan's patch pass rate: shown patches that a fresh abaplint run finds nothing new in. */
  shownPass: Proportion;
}

export function cleanCoreMetrics(
  levels: readonly LevelResult[],
  inv: readonly InvarianceResult[],
  patches: readonly PatchResult[],
  gold: readonly { correct: boolean }[] = [],
): CleanCoreMetrics {
  const share = (rs: readonly { correct: boolean }[]) =>
    wilson(rs.filter((r) => r.correct).length, rs.length);
  const tried = patches.filter((p) => p.status !== "not_found");
  const verified = patches.filter((p) => p.status === "verified");
  const op12 = levels.filter((r) => (OP12 as readonly string[]).includes(r.variant));
  const probes = levels.filter((r) => (PROBES as readonly string[]).includes(r.variant));
  return {
    levelCorrect: share([...op12, ...gold]),
    op12: share(op12),
    probes: share(probes),
    byVariant: Object.fromEntries(
      [...OP12, ...PROBES].map((v) => [v, share(levels.filter((r) => r.variant === v))]),
    ) as Record<Variant, Proportion>,
    gold: share(gold),
    invariance: share(inv),
    patchVerified: wilson(verified.length, tried.length),
    shownPass: wilson(verified.filter((p) => p.recheck?.passed).length, verified.length),
  };
}
