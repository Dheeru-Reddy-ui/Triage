import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Finding, type GateResult, type Landscape, planImports, runGate } from "@triage/core";
import { prepareReview, realLandscape } from "@triage/ingest";
import { loadFixtures, loadSet, repoRoot } from "../run/sets";

/**
 * pnpm evals:real [--target K4Q] [--sample 30] [--cases G-ABAP-001,G-PLAN-001] [--no-write]
 * The gate on real code (plan P2): the Kestrel landscape with the replayed open-source history.
 *  1. The scripted demo stays deterministic: its cases (the hero review and the hero bundle's plan)
 *     give the same decision, return code, findings and order on the real landscape as on the
 *     seeded one.
 *  2. Real changes: the next `--sample` transports in the target's import queue, reviewed in queue
 *     order against the target. Their decisions, findings and timings are reported, not scored:
 *     real history has no labels (set R, P5, adds them).
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const log = (m: string) => process.stdout.write(`${m}\n`);

const fingerprint = (f: Finding) =>
  `${f.severity}|${f.check}|${f.rule ?? ""}|${f.object ?? ""}|${f.line ?? ""}|${f.ref ?? ""}`;

function sameResult(a: GateResult, b: GateResult): string | undefined {
  if (a.decision !== b.decision) return `decision ${a.decision} → ${b.decision}`;
  if (a.rc !== b.rc) return `rc ${a.rc} → ${b.rc}`;
  const fa = a.findings.map(fingerprint).sort();
  const fb = b.findings.map(fingerprint).sort();
  if (fa.join("\n") !== fb.join("\n")) {
    const added = fb.filter((x) => !fa.includes(x));
    const removed = fa.filter((x) => !fb.includes(x));
    return `findings differ: +${JSON.stringify(added)} -${JSON.stringify(removed)}`;
  }
  return undefined;
}

async function main(): Promise<void> {
  const root = repoRoot();
  const target = arg("target") ?? "K4Q";
  const sample = Number(arg("sample") ?? "30");
  const kestrel = loadFixtures(root).find((f) => f.id === "kestrel");
  if (!kestrel) throw new Error("fixture kestrel not found");

  // 1. The demo's cases on the real landscape.
  const ids = (arg("cases") ?? "G-ABAP-001,G-PLAN-001").split(",");
  const heroes = loadSet("G", root).scenarios.filter((s) => ids.includes(s.id));
  if (heroes.length !== ids.length) throw new Error(`cases not found: ${ids.join(", ")}`);
  const hero: Array<{
    id: string;
    same: boolean;
    diff?: string | undefined;
    seededMs: number;
    realMs: number;
  }> = [];
  for (const s of heroes) {
    const seeded = s.landscape as Landscape;
    const run = (L: Landscape): string | GateResult => {
      if (s.module !== "planner") return runGate(L, s.review);
      const p = planImports(L, { target: s.review.target, change: s.review.change, bundle: s.review.bundle });
      return JSON.stringify({
        decision: p.decision,
        order: p.order,
        steps: p.steps,
        blockers: p.blockers,
        cycles: p.cycles,
      });
    };
    let t0 = performance.now();
    const a = run(seeded);
    const seededMs = performance.now() - t0;
    const real = realLandscape(seeded, root);
    await prepareReview(real, s.review.target);
    t0 = performance.now();
    const b = run(real.landscape);
    const realMs = performance.now() - t0;
    const diff =
      typeof a === "string" || typeof b === "string"
        ? a === b
          ? undefined
          : `plan ${String(a)} → ${String(b)}`
        : sameResult(a, b);
    hero.push({
      id: s.id,
      same: diff === undefined,
      diff,
      seededMs: Math.round(seededMs),
      realMs: Math.round(realMs),
    });
    log(
      `${s.id}: ${diff === undefined ? "same" : `DIFFERENT (${diff})`} · seeded ${Math.round(seededMs)} ms · real ${Math.round(realMs)} ms`,
    );
  }

  // 2. Real changes in the target's queue.
  const real = realLandscape(kestrel.landscape as Landscape, root);
  const t0 = performance.now();
  const loaded = await prepareReview(real, target);
  const loadMs = performance.now() - t0;
  log(`loaded ${loaded} versions for ${target} in ${Math.round(loadMs)} ms`);
  const queue = real.landscape.transports
    .filter((t) => t.status === "released" && !t.imported[target] && t.attributes.repo !== undefined)
    .sort((a, b) => ((a.exportedAt ?? "") < (b.exportedAt ?? "") ? -1 : 1));
  const reviews: Array<{
    id: string;
    repo: unknown;
    description: string;
    objects: number;
    decision: string;
    rc: number;
    findings: Record<string, number>;
    blocks: string[];
    ms: number;
  }> = [];
  for (const t of queue.slice(0, sample)) {
    const s0 = performance.now();
    const r = runGate(real.landscape, { change: t.id, target });
    const ms = Math.round(performance.now() - s0);
    const counts: Record<string, number> = {};
    for (const f of r.findings)
      counts[`${f.severity} ${f.check}`] = (counts[`${f.severity} ${f.check}`] ?? 0) + 1;
    const blocks = r.findings
      .filter((f) => f.severity === "BLOCK")
      .map(
        (f) =>
          `${f.check}${f.rule ? `/${f.rule}` : ""} ${f.object ?? ""}${f.line ? `:${f.line}` : ""} ${f.message}`,
      );
    reviews.push({
      id: t.id,
      repo: t.attributes.repo,
      description: t.description,
      objects: t.items.length,
      decision: r.decision,
      rc: r.rc,
      findings: counts,
      blocks,
      ms,
    });
    log(
      `${t.id} ${String(t.attributes.repo).padEnd(12)} ${r.decision.padEnd(5)} rc ${r.rc} ${String(ms).padStart(6)} ms  ${t.description}`,
    );
    for (const b of blocks.slice(0, 3)) log(`    ${b}`);
  }

  const decisions: Record<string, number> = {};
  for (const r of reviews) decisions[r.decision] = (decisions[r.decision] ?? 0) + 1;
  const times = reviews.map((r) => r.ms).sort((a, b) => a - b);
  const pctl = (p: number) => times[Math.min(times.length - 1, Math.floor(p * times.length))] ?? 0;
  const summary = {
    target,
    heroSame: hero.every((h) => h.same),
    hero,
    queued: queue.length,
    reviewed: reviews.length,
    decisions,
    latencyMs: { p50: pctl(0.5), p95: pctl(0.95), max: times[times.length - 1] ?? 0 },
    loadMs: Math.round(loadMs),
  };
  log(JSON.stringify(summary, null, 2));
  if (!flag("no-write")) {
    const dir = join(root, "evals", "runs");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `real-${target}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(file, `${JSON.stringify({ summary, reviews }, null, 2)}\n`);
    log(`wrote ${file}`);
  }
  if (!summary.heroSame) process.exit(1);
}

main().catch((e: unknown) => {
  process.stderr.write(`${(e as Error).stack ?? String(e)}\n`);
  process.exit(1);
});
