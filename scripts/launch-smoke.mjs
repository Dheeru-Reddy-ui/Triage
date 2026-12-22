// Rehearse the API image file layout and migration Job against a disposable PostgreSQL 17.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const cwd = mkdtempSync(join(tmpdir(), "triage-smoke-"));
for (let i = 0; i < 6; i++)
  assert(!existsSync(resolve(cwd, "../".repeat(i), ".env")), "Smoke test needs a clean temp directory");
cpSync("apps/api/dist", cwd, { recursive: true });
for (const name of [
  "pnpm-workspace.yaml",
  "infra/gateway/roles.yaml",
  "packages/ai/prompts",
  "packages/db/drizzle",
  "evals/fixtures",
  "evals/catalog",
  "evals/golden",
  "evals/published/latest.json",
])
  cpSync(name, join(cwd, name), { recursive: true });
const password = randomBytes(32).toString("hex");
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    env: { ...process.env, POSTGRES_PASSWORD: password },
  }).trim();
const cid = docker(
  "run",
  "-d",
  "--rm",
  "--pull=never",
  "-e",
  "POSTGRES_PASSWORD",
  "-p",
  "127.0.0.1::5432",
  "postgres:17-alpine",
);
assert.match(cid, /^[a-f0-9]{64}$/);
let api;
try {
  const host = docker("port", cid, "5432/tcp");
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  for (let i = 0; i < 60; i++) {
    if (
      docker("exec", cid, "sh", "-c", "pg_isready -h 127.0.0.1 -U postgres || true").includes(
        "accepting connections",
      )
    )
      break;
    await delay(500);
  }
  execFileSync("docker", ["exec", "-i", cid, "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres"], {
    input: `CREATE ROLE triage_owner LOGIN PASSWORD '${password}';
 CREATE DATABASE triage OWNER triage_owner;
 CREATE ROLE triage_app LOGIN NOBYPASSRLS PASSWORD '${password}';
 CREATE ROLE triage_copilot NOLOGIN NOBYPASSRLS;
 GRANT triage_copilot TO triage_owner WITH ADMIN OPTION;
 GRANT triage_app TO triage_owner;`,
  });
  const url = (user) => "postgres://" + user + ":" + password + "@" + host + "/triage";
  const env = {
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: standalone smoke script outside Turbo needs the Windows system directory.
    SystemRoot: process.env.SystemRoot,
    PATH: process.env.PATH,
    NODE_ENV: "production",
    TRIAGE_MIGRATIONS_DIR: join(cwd, "packages/db/drizzle"),
  };
  for (let i = 0; i < 2; i++)
    execFileSync(process.execPath, ["migrate.mjs"], {
      cwd,
      env: { ...env, DATABASE_MIGRATE_URL: url("triage_owner") },
      stdio: "inherit",
    });
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  await once(server, "close");
  const base = "http://127.0.0.1:" + port;
  const secret = () => randomBytes(32).toString("base64");
  api = spawn(process.execPath, ["server.mjs"], {
    cwd,
    stdio: "inherit",
    env: {
      ...env,
      TRIAGE_LANDSCAPE: "demo",
      TRIAGE_AI_MODE: "offline",
      TRIAGE_MASTER_KEY: secret(),
      TRIAGE_SIGNING_SEED: secret(),
      AUTH_SECRET: secret(),
      DATABASE_URL: url("triage_app"),
      API_PORT: String(port),
      TRIAGE_API_URL: base,
      HOST: "127.0.0.1",
    },
  });
  for (let i = 0; i < 60 && api.exitCode === null; i++) {
    if (
      await fetch(base + "/readyz", { signal: AbortSignal.timeout(1500) })
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await delay(500);
  }
  for (const path of ["/healthz", "/readyz", "/metrics", "/openapi.json"]) {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200, path);
    await response.text();
  }
  console.log("PASS production API, schema, monitoring and repeatable migration");
} finally {
  api?.kill();
  docker("stop", "-t", "2", cid);
}
