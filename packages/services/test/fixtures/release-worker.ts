/**
 * A release worker as its own process, for the crash test (plan P8, done-when 1): TRiage's engine
 * against a Postgres URL. With CRASH_HANG=<where>:<key> it stops in the deploy with that idempotency
 * key and waits there, at `before` (attempt recorded, nothing done), `inside` (the effect written,
 * its transaction still open) or `after` (committed, the workflow not told yet), so the test can kill
 * it at exactly that point. It loads, says READY, and starts on "GO" from stdin.
 */
import { LandscapeIndex } from "@triage/core";
import { openDatabase } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { Engine } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import { releaseActivities } from "../../src/releases/activities";
import { linkKey } from "../../src/releases/links";
import { PgWorkflowStore } from "../../src/workflow-store";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const say = (line: string) => process.stdout.write(`${line}\n`);
const run = { workspaceId: env("CRASH_WS"), id: env("CRASH_RUN") };
const hangAt = process.env.CRASH_HANG ?? "";
const name = env("CRASH_WORKER");

const { db, close } = await openDatabase(env("CRASH_DB_URL"), { max: 4 });
const idx = new LandscapeIndex(demoLandscape());
const deployed: string[] = [];
const hang = (where: string) => async (key: string) => {
  if (where === "after") deployed.push(key);
  if (hangAt !== `${where}:${key}`) return;
  say(`HANG ${where} ${key}`);
  await new Promise<void>(() => {});
};
const engine = new Engine({
  store: new PgWorkflowStore(db),
  workflows: releaseWorkflows,
  activities: releaseActivities({
    db,
    landscape: () => idx,
    links: { key: linkKey("crash-test-secret-000000000000000000"), webUrl: "http://localhost:3040" },
    hooks: { beforeDeploy: hang("before"), inDeploy: hang("inside"), afterDeploy: hang("after") },
  }),
  owner: name,
  leaseMs: 1_500,
  log: (msg, data) => say(`LOG ${msg} ${JSON.stringify(data ?? {})}`),
});
// Loaded and connected; the test says when to start, so workers can load while another runs.
say(`READY ${name}`);
await new Promise<void>((resolve) => {
  let input = "";
  process.stdin.setEncoding("utf8").on("data", (d: string) => {
    input += d;
    if (input.includes("GO")) resolve();
  });
});
const until = Date.now() + 90_000;
for (;;) {
  await engine.tick();
  const r = await engine.get(run);
  if (r && r.status !== "running") {
    say(`DEPLOYED ${JSON.stringify(deployed)}`);
    say(`DONE ${r.status}`);
    break;
  }
  if (Date.now() > until) {
    say("TIMEOUT");
    break;
  }
  await new Promise((r) => setTimeout(r, 100));
}
await close();
process.exit(0);
