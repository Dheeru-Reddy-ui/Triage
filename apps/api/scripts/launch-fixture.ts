import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@triage/ai";
import { MockProviders, standinResponder } from "@triage/ai/testing";

const mock = await new MockProviders().start();
mock.keys.set("groq", "local-fixture-1927");
mock.responder = (name, body) => (body.max_tokens === 1 ? { content: "ok" } : standinResponder(name, body));
const path = join(mkdtempSync(join(tmpdir(), "triage-launch-")), "roles.yaml");
const registry = readFileSync(join(repoRoot(), "infra/gateway/roles.yaml"), "utf8");
const local = registry.replace("https://api.groq.com/openai/v1", mock.url + "/groq/v1");
if (local === registry) throw Error("Missing local Groq mapping");
writeFileSync(path, local);
Object.assign(process.env, {
  TRIAGE_MODELS_FILE: path,
  TRIAGE_AI_MODE: "auto",
  TRIAGE_AI_STANDIN: "1",
  DATABASE_URL: "pglite:memory",
  DATABASE_MIGRATE_URL: "",
  HOST: "127.0.0.1",
  TRIAGE_WORKFLOWS: "embedded",
  API_PORT: "8040",
  TRIAGE_REKOR_ENABLED: "false",
  TRIAGE_MASTER_KEY: randomBytes(32).toString("base64"),
  TRIAGE_SIGNING_SEED: randomBytes(32).toString("base64"),
  AUTH_SECRET: randomBytes(32).toString("base64"),
  SMTP_URL: "",
  VALKEY_URL: "",
  GROQ_API_KEY: "",
  NVIDIA_API_KEY: "",
  OPENROUTER_API_KEY: "",
  ZAI_API_KEY: "",
  TRIAGE_PUBLIC_URL: "http://localhost:3040",
  TRIAGE_API_URL: "http://localhost:8040",
});
await import("../src/server");
