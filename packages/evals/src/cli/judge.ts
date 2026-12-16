import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AiCaseRecord } from "../harness/ai-eval";
import { Cassette, type CassetteMode } from "../harness/cassette";
import { calibrate, type JudgeItem, judgeItems, LABELS_NEEDED, sampleItems } from "../harness/judge";
import { makeRunner, type RunnerKind } from "../harness/runners";
import { repoRoot } from "../run/sets";

/**
 * pnpm evals:judge sample [--from evals/runs/latest-AI-<label>.json] [--n 60] [--force]
 *   Writes evals/judge/labels.jsonl: explanations to label, each with "human": null. A person sets
 *   "human" to true (every statement is supported by the evidence) or false, item by item.
 * pnpm evals:judge calibrate [--runner standin|hosted] [--pin judge=provider:model] [--cassette ...]
 *   Runs the judge on the labeled items and reports Cohen's kappa against the human labels. Writes
 *   evals/published/judge-calibration.json; judge-scored metrics are published only when
 *   kappa >= 0.8 on 60 labels.
 */

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const root = repoRoot();
const labelsPath = arg("labels") ?? join(root, "evals", "judge", "labels.jsonl");
const readItems = (): JudgeItem[] =>
  readFileSync(labelsPath, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as JudgeItem);

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (cmd === "sample") {
    const from = arg("from") ?? join(root, "evals", "runs", "latest-AI-standin.json");
    if (!existsSync(from)) throw new Error(`no run at ${from}: run pnpm evals:ai first`);
    if (existsSync(labelsPath) && !process.argv.includes("--force")) {
      const labeled = readItems().filter((i) => i.human !== null).length;
      throw new Error(`${labelsPath} exists with ${labeled} labels; pass --force to replace it`);
    }
    const run = JSON.parse(readFileSync(from, "utf8")) as { results: AiCaseRecord[]; label: string };
    const items = sampleItems(run.results, Number(arg("n") ?? LABELS_NEEDED));
    mkdirSync(dirname(labelsPath), { recursive: true });
    writeFileSync(labelsPath, `${items.map((i) => JSON.stringify(i)).join("\n")}\n`);
    console.log(`${items.length} items from run ${run.label} written to ${labelsPath}`);
    console.log('Set "human" on each to true (faithful) or false, then run: pnpm evals:judge calibrate');
    return;
  }
  if (cmd === "calibrate") {
    const items = readItems();
    const labeled = items.filter((i) => i.human !== null);
    const mode = arg("cassette") as CassetteMode | undefined;
    const kind = (arg("runner") ?? "standin") as RunnerKind;
    const pinArg = arg("pin");
    const pin = pinArg
      ? { [pinArg.split("=")[0] as string]: pinArg.slice(pinArg.indexOf("=") + 1) }
      : undefined;
    const cassette = mode
      ? new Cassette(arg("cassette-file") ?? join(root, "evals", "cassettes", `judge-${kind}.jsonl`), mode)
      : undefined;
    const runner = await makeRunner({ kind, pin, cassette });
    if (!runner.router) throw new Error("the judge needs a model runner (standin, hosted or local)");
    let judged: Awaited<ReturnType<typeof judgeItems>>;
    try {
      judged = await judgeItems(runner.router, labeled);
    } finally {
      cassette?.save();
      await runner.stop();
    }
    const c = calibrate(items, judged);
    const f = (x: number | null) => (x === null ? "n/a" : x.toFixed(3));
    console.log(`judge ${runner.models.judge?.join(" > ")}: ${c.judged}/${c.labeled} labeled items judged`);
    console.log(`  kappa ${f(c.kappa)}${c.kappaCi ? ` (95% CI ${f(c.kappaCi[0])}-${f(c.kappaCi[1])})` : ""}`);
    console.log(`  agreement ${f(c.agreement)}, confusion judge/human ${JSON.stringify(c.confusion)}`);
    console.log(`  ${c.reportable ? "REPORTABLE" : "NOT REPORTABLE"}: ${c.why}`);
    const out = join(root, "evals", "published", "judge-calibration.json");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(
      out,
      `${JSON.stringify({ date: new Date().toISOString(), runner: kind, models: runner.models.judge, ...c }, null, 1)}\n`,
    );
    return;
  }
  console.error("usage: evals:judge sample|calibrate [options]");
  process.exitCode = 2;
}

await main();
