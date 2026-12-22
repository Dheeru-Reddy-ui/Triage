import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const read = (name) => JSON.parse(readFileSync(new URL("../evals/" + name, import.meta.url), "utf8"));
const report = read("heldout/OPENED.json");
const seal = read("heldout/SEAL.json");
if (
  report.plaintextSha256 !== seal.plaintext.sha256 ||
  report.metrics.cases !== seal.summary.total ||
  report.metrics.blockerRecall.n !== seal.summary.byDecision.BLOCK ||
  report.metrics.decisionAccuracy.n !== seal.summary.total ||
  report.metrics.falseBlockRate.n !== seal.summary.total - seal.summary.byDecision.BLOCK ||
  !/^[a-f0-9]{40}$/.test(report.commit) ||
  !isDeepStrictEqual(report, read("published/latest.json").heldout)
)
  throw Error("Missing, partial or inconsistent launch record");
for (const [name, min, max] of [
  ["blockerRecall", 0.995, 1],
  ["decisionAccuracy", 0.99, 1],
  ["falseBlockRate", 0, 0.02],
  ["exactLine", 0.98, 1],
]) {
  const metric = report.metrics[name];
  if (
    !Number.isSafeInteger(metric.k) ||
    !Number.isSafeInteger(metric.n) ||
    metric.k < 0 ||
    metric.k > metric.n ||
    metric.n <= 0
  )
    throw Error("Invalid metric counts");
  const value = metric.k / metric.n;
  if (!Number.isFinite(value) || value !== metric.value || value < min || value > max) {
    console.error("Launch threshold failed", name, value);
    process.exitCode = 1;
  }
}
