import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type LoadResult, loadDirectory } from "../scenario/load";
import type { FixtureDef } from "../scenario/schema";

/** Repository root: the folder holding pnpm-workspace.yaml. */
export function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = resolve(dir, "..");
  }
  throw new Error("pnpm-workspace.yaml not found above packages/evals");
}

/** Eval sets on disk. H is not here: it is opened once, by `pnpm heldout:open`. */
export const SET_DIRS: Record<string, string> = {
  G: "evals/golden",
  M: "evals/mutation",
  A: "evals/adversarial",
  L: "evals/live",
};

export function loadFixtures(root = repoRoot()): FixtureDef[] {
  const dir = join(root, "evals/fixtures");
  if (!existsSync(dir)) return [];
  return [...loadDirectory(dir).fixtures.values()];
}

export function loadSet(set: string, root = repoRoot()): LoadResult {
  const rel = SET_DIRS[set];
  if (!rel) throw new Error(`unknown set ${set}; use one of ${Object.keys(SET_DIRS).join(", ")}`);
  const dir = join(root, rel);
  if (!existsSync(dir)) return { scenarios: [], fixtures: new Map() };
  return loadDirectory(dir, loadFixtures(root));
}
