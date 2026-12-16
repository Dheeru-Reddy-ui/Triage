import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./run/sets";

/** The latest published eval report (pnpm evals:publish), or undefined when none was published. */
export function latestPublished(root = repoRoot()): Record<string, unknown> | undefined {
  const path = join(root, "evals", "published", "latest.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : undefined;
}
