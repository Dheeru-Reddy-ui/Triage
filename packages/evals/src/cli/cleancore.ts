import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadCleanCoreCatalog } from "@triage/ingest";
import {
  CC_PATCHES_PER_TABLE,
  CC_PER_VARIANT,
  CC_SEED,
  cleanCoreMetrics,
  invariance,
  levelCases,
  PROBES,
  patchCases,
  probePool,
  scoreLevel,
} from "../cleancore/eval";
import { goldLevels, loadGold } from "../cleancore/gold";
import { loadSnapshots } from "../mutation/generate";
import { describeRevision, revision } from "../run/revision";
import { repoRoot } from "../run/sets";
import type { Proportion } from "../run/stats";

/**
 * pnpm evals:cleancore [--per 60] [--patches 20] [--show-failures 20] [--no-write]
 * The clean-core advisor (plan P10): level correctness on operator 12 (E.2) and on G's labelled
 * objects, harmless mutations that must not move a level, and the share of rule patches that pass
 * abaplint. Needs `pnpm ingest` (the repositories and SAP's Cloudification Repository).
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const pct = (p: Proportion) =>
  p.value === null
    ? "n/a"
    : `${(p.value * 100).toFixed(1)}% (${p.k}/${p.n}, 95% CI ${((p.low ?? 0) * 100).toFixed(1)}-${((p.high ?? 0) * 100).toFixed(1)})`;

/** Plan P10's done-when, and the invariance the advisor owes harmless edits. */
const THRESHOLDS = [
  { metric: "levelCorrect", op: ">=", value: 0.99 },
  { metric: "probes", op: ">=", value: 0.99 },
  { metric: "invariance", op: ">=", value: 0.99 },
  { metric: "patchVerified", op: ">=", value: 0.95 },
  { metric: "shownPass", op: ">=", value: 0.95 },
] as const;

async function main() {
  const root = repoRoot();
  const catalog = loadCleanCoreCatalog(root);
  if (!catalog) throw new Error("data/catalog/cloudification.json is missing: run pnpm ingest");
  const per = Number(arg("per") ?? CC_PER_VARIANT);
  const perTable = Number(arg("patches") ?? CC_PATCHES_PER_TABLE);
  const t0 = Date.now();
  const snapshots = await loadSnapshots(root);
  console.log(
    `clean core: ${snapshots.map((s) => `${s.repo} (${s.objects.size})`).join(", ")}; repository at ${catalog.commit?.slice(0, 7)} with ${catalog.size} objects`,
  );

  const labelled = loadGold(root).catalog;
  if (catalog.commit && labelled !== catalog.commit)
    console.log(
      `  note: G's labels were written against the repository at ${labelled.slice(0, 7)}; states may have moved since`,
    );

  // Probe candidates come from the repository's raw records, resolved through the index.
  const raw = JSON.parse(readFileSync(join(root, "data/catalog/cloudification.json"), "utf8")) as {
    entries: Array<{ key: string }>;
  };
  const pool = probePool(raw.entries, catalog);
  const cases = levelCases(snapshots, per, undefined, pool);
  const levels = cases.map((c) => scoreLevel(c, catalog));
  const t1 = Date.now();
  const inv = invariance(snapshots, catalog);
  const t2 = Date.now();
  const gold = goldLevels(root, catalog);
  const patches = patchCases(snapshots, catalog, perTable);
  const t3 = Date.now();
  const m = cleanCoreMetrics(levels, inv, patches, gold);
  const rev = revision(root);

  console.log(
    `\nTRiage eval: clean core, commit ${describeRevision(rev)}, ${((t3 - t0) / 1000).toFixed(1)} s (levels ${((t1 - t0) / 1000).toFixed(1)} s, invariance ${((t2 - t1) / 1000).toFixed(1)} s, patches ${((t3 - t2) / 1000).toFixed(1)} s)`,
  );
  console.log(`  level correct          ${pct(m.levelCorrect)}`);
  console.log(`    operator 12          ${pct(m.op12)}`);
  console.log(`      SAP table write    ${pct(m.byVariant.write_sap_table)}`);
  console.log(`      ABAP Cloud         ${pct(m.byVariant.cloud_not_released)}`);
  console.log(`    G labels             ${pct(m.gold)}`);
  console.log(`  level probes           ${pct(m.probes)}`);
  for (const v of PROBES) console.log(`    ${v.padEnd(20)} ${pct(m.byVariant[v])}`);
  console.log(`  harmless keep levels   ${pct(m.invariance)}`);
  console.log(`  rule patches verified  ${pct(m.patchVerified)}`);
  console.log(
    `  shown patches pass     ${pct(m.shownPass)} (re-checked by a fresh abaplint run of the whole repository)`,
  );
  const status = (s: string) => patches.filter((p) => p.status === s).length;
  console.log(
    `  patch outcomes         verified ${status("verified")}, rejected ${status("rejected")}, declined ${status("declined")}, read not found ${status("not_found")}`,
  );

  const show = Number(arg("show-failures") ?? 20);
  const bad = [
    ...levels
      .filter((r) => !r.correct)
      .map(
        (r) =>
          `  ${r.id} [${r.repo}] ${r.object}: level ${r.level}, ${JSON.stringify(r.found ?? "use not found")} expected ${JSON.stringify(r.expected)}`,
      ),
    ...inv
      .filter((r) => !r.correct)
      .map(
        (r) =>
          `  ${r.id} [${r.repo}] ${r.object}: ${r.before} -> ${r.after}${r.sameUses ? "" : ", uses moved"}`,
      ),
    ...gold
      .filter((g) => !g.correct)
      .map(
        (g) =>
          `  ${g.id} ${g.object} v${g.v}: ${g.level} expected ${g.expected}${g.missing.length ? `; missing ${g.missing.join(", ")}` : ""}${g.extra.length ? `; extra ${g.extra.join(", ")}` : ""}`,
      ),
    ...patches
      .filter((p) => p.status === "rejected" || p.status === "declined" || p.status === "not_found")
      .map((p) => `  ${p.id} [${p.repo}] ${p.object}: ${p.status}${p.reason ? ` (${p.reason})` : ""}`),
    ...patches
      .filter((p) => p.status === "verified" && !p.recheck?.passed)
      .map(
        (p) =>
          `  ${p.id} [${p.repo}] ${p.object}: shown, but a fresh abaplint run finds ${p.recheck?.newIssues ?? "?"} new issue(s)`,
      ),
  ];
  if (bad.length) {
    console.log(`\n${bad.length} case(s) not passing (showing ${Math.min(show, bad.length)}):`);
    for (const line of bad.slice(0, show)) console.log(line);
  }

  const thresholds = THRESHOLDS.map((t) => {
    const actual = m[t.metric].value;
    return { t, actual, ok: actual !== null && actual >= t.value };
  });
  console.log("\nthresholds:");
  for (const { t, actual, ok } of thresholds)
    console.log(
      `  ${ok ? "ok  " : "FAIL"} ${t.metric} ${t.op} ${t.value} (actual ${actual === null ? "n/a" : actual.toFixed(4)})`,
    );

  if (!flag("no-write")) {
    const dir = join(root, "evals/runs");
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const record = {
      set: "CC",
      commit: rev.commit,
      dirty: rev.dirty,
      date: new Date().toISOString(),
      seed: CC_SEED,
      perVariant: per,
      probePool: Object.fromEntries(Object.entries(pool).map(([k, v]) => [k, v.length])),
      patchesPerTable: perTable,
      catalog: { commit: catalog.commit, objects: catalog.size },
      repos: snapshots.map((s) => ({ repo: s.repo, objects: s.objects.size })),
      metrics: m,
      thresholds,
      levels,
      invariance: inv,
      gold,
      patches,
    };
    writeFileSync(join(dir, `CC-${stamp}.json`), `${JSON.stringify(record, null, 2)}\n`);
    writeFileSync(join(dir, "latest-CC.json"), `${JSON.stringify(record, null, 2)}\n`);
  }
  if (thresholds.some((x) => !x.ok)) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
