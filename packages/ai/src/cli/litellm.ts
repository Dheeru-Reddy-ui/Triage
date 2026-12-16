import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { litellmYaml } from "../litellm";
import { loadRoles, repoRoot } from "../roles";

/** Regenerates infra/gateway/litellm.yaml from roles.yaml. `--check` exits 1 when they disagree. */
const path = join(repoRoot(), "infra", "gateway", "litellm.yaml");
const text = litellmYaml(loadRoles());
if (process.argv.includes("--check")) {
  const current = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  if (current !== text) {
    console.error("infra/gateway/litellm.yaml is out of date: run pnpm --filter @triage/ai litellm");
    process.exit(1);
  }
  console.log("litellm.yaml matches roles.yaml");
} else {
  writeFileSync(path, text);
  console.log(`wrote ${path}`);
}
