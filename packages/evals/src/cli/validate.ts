import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { type LoadResult, loadDirectory, loadText } from "../scenario/load";
import { summarize } from "../scenario/summary";

/**
 * Validate scenario files: `pnpm --filter @triage/evals validate <dir-or-file>...`
 *
 * Loads every document, resolves `extends`, checks referential integrity and `lineContains`, and
 * prints counts per decision, class and module. Exit code 1 if any path is invalid.
 */

function load(path: string): LoadResult {
  const abs = resolve(path);
  if (!existsSync(abs)) throw new Error(`no such file or directory: ${path}`);
  return statSync(abs).isDirectory() ? loadDirectory(abs) : loadText(readFileSync(abs, "utf8"), abs);
}

const paths = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (paths.length === 0) {
  console.error("usage: validate <dir-or-file>...");
  process.exit(2);
}

let failed = false;
for (const p of paths) {
  try {
    const result = load(p);
    const s = summarize(result.scenarios);
    console.log(`${p}: ${s.total} scenarios, ${result.fixtures.size} fixtures`);
    console.log(`  decisions:    ${JSON.stringify(s.byDecision)}`);
    console.log(`  classes:      ${JSON.stringify(s.byClass)}`);
    console.log(`  modules:      ${JSON.stringify(s.byModule)}`);
    console.log(`  target roles: ${JSON.stringify(s.byTargetRole)}`);
  } catch (err) {
    failed = true;
    console.error(`${p}: ${(err as Error).message}`);
  }
}
process.exitCode = failed ? 1 : 0;
