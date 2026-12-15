// Writes a local .env from .env.example with fresh random secrets, if .env doesn't exist yet.
// Provider keys stay empty: you add your own free keys by hand. Never overwrites an existing .env.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, ".env");
if (existsSync(target)) {
  console.log(".env exists; left as is");
  process.exit(0);
}
const fill = {
  TRIAGE_MASTER_KEY: randomBytes(32).toString("base64"),
  TRIAGE_SIGNING_SEED: randomBytes(32).toString("base64"),
  AUTH_SECRET: randomBytes(32).toString("base64url"),
};
const text = readFileSync(join(root, ".env.example"), "utf8").replace(
  /^(TRIAGE_MASTER_KEY|TRIAGE_SIGNING_SEED|AUTH_SECRET)=$/gm,
  (_, name) => `${name}=${fill[name]}`,
);
writeFileSync(target, text, { mode: 0o600 });
console.log("wrote .env with fresh local secrets (git-ignored); add provider keys yourself if you have them");
