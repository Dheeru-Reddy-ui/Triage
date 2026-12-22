/**
 * Plan P8, done-when 1: kill the worker mid-deploy and the release resumes on another, every deploy
 * happening exactly once. Workers are separate processes on one database (PGlite behind its socket
 * server, which keeps each transaction on its own connection as Postgres does); the test kills them
 * with SIGKILL at three points of the same release's deploys:
 *   1. before the first transport's import (its attempt recorded, nothing imported);
 *   2. inside the second's transaction (the import written, not committed);
 *   3. after the third's commit (imported, the workflow not told yet).
 * A last worker finishes the release. Each import then exists once, with its audit event once.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { LandscapeIndex } from "@triage/core";
import { type Database, openDatabase, schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import type { HistoryEvent } from "@triage/workflows/engine";
import { Engine } from "@triage/workflows/engine";
import { releaseWorkflows, type StageSpec } from "@triage/workflows/release";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRelease, getRelease, PgWorkflowStore, runOf } from "../src/index";
import { reserveSharedAi } from "../src/quota";
import { type TestPlatform, testPlatform } from "../src/testing";

const WORKER = fileURLToPath(new URL("./fixtures/release-worker.ts", import.meta.url));
const CWD = fileURLToPath(new URL("..", import.meta.url));
const STAGES: StageSpec[] = [
  { id: "validate", kind: "validate" },
  { id: "plan", kind: "plan", target: "K4P" },
  { id: "deploy-K4P", kind: "deploy", system: "K4P" },
  { id: "verify-K4P", kind: "verify", system: "K4P" },
];

interface Worker {
  child: ChildProcess;
  lines: string[];
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Resolves with the first line that starts with `prefix`. */
  line(prefix: string, ms?: number): Promise<string>;
  go(): void;
}

function worker(name: string, env: Record<string, string>): Worker {
  const child = spawn(process.execPath, ["--import", "tsx", WORKER], {
    cwd: CWD,
    env: { ...process.env, ...env, CRASH_WORKER: name },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines: string[] = [];
  const waiting: Array<{ prefix: string; resolve: (l: string) => void }> = [];
  let buf = "";
  child.stdout?.setEncoding("utf8").on("data", (d: string) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const l = buf.slice(0, i).trimEnd();
      buf = buf.slice(i + 1);
      lines.push(l);
      for (const w of [...waiting])
        if (l.startsWith(w.prefix)) {
          waiting.splice(waiting.indexOf(w), 1);
          w.resolve(l);
        }
    }
  });
  let err = "";
  child.stderr?.setEncoding("utf8").on("data", (d: string) => {
    err += d;
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on("exit", (code, signal) => resolve({ code, signal })),
  );
  return {
    child,
    lines,
    exited,
    go: () => child.stdin?.write("GO\n"),
    line: (prefix, ms = 60_000) =>
      new Promise((resolve, reject) => {
        const seen = lines.find((l) => l.startsWith(prefix));
        if (seen) return resolve(seen);
        const t = setTimeout(
          () => reject(new Error(`${name}: no "${prefix}" in ${ms} ms\n${lines.join("\n")}\n${err}`)),
          ms,
        );
        waiting.push({
          prefix,
          resolve: (l) => {
            clearTimeout(t);
            resolve(l);
          },
        });
        void exited.then(() =>
          setTimeout(
            () => reject(new Error(`${name} exited without "${prefix}"\n${lines.join("\n")}\n${err}`)),
            50,
          ),
        );
      }),
  };
}

describe("a worker killed mid-deploy", () => {
  let t: TestPlatform;
  let server: PGLiteSocketServer;
  let remote: Database;
  let url: string;
  let ws: string;
  let releaseId: string;
  let keys: string[];

  beforeAll(async () => {
    t = await testPlatform();
    const s = await t.signUp("lena@acme.test", "Lena Brandt");
    ({ workspaceId: ws } = await t.createOrg(s, "Acme Retail"));
    const idx = new LandscapeIndex(demoLandscape());
    // Only records the run: the workers run it.
    const starter = new Engine({
      store: new PgWorkflowStore(t.db),
      workflows: releaseWorkflows,
      activities: {},
    });
    ({ id: releaseId } = await createRelease(
      {
        db: t.db,
        landscape: () => idx,
        workflows: {
          start: (r, ty, i) => starter.start(r, ty, i),
          signal: (r, n, p) => starter.signal(r, n, p),
        },
      },
      ws,
      { type: "user", id: s.userId, name: "Lena Brandt", role: "release_manager" },
      {
        name: "Campaign pricing",
        kind: "normal",
        stages: STAGES,
        items: [
          { kind: "transport", ref: "K4DK900224" },
          { kind: "transport", ref: "K4DK900231" },
          { kind: "transport", ref: "K4DK900240" },
        ],
        via: "api",
      },
    ));
    const items = await withWorkspace(t.db, ws, (tx) =>
      tx
        .select()
        .from(schema.releaseItems)
        .where(eq(schema.releaseItems.releaseId, releaseId))
        .orderBy(asc(schema.releaseItems.position)),
    );
    keys = items.map((i) => `${releaseId}:K4P:${i.id}`);
    // From here on everything, the test included, goes through the socket.
    const raw = await t.asSuperuser(async (r) => r);
    server = new PGLiteSocketServer({ db: raw, host: "127.0.0.1", port: 0, maxConnections: 16 });
    await server.start();
    url = `postgres://postgres:postgres@${server.getServerConn()}/postgres?sslmode=disable`;
    remote = await openDatabase(url, { max: 2 });
  }, 120_000);

  afterAll(async () => {
    await remote?.close();
    await server?.stop();
  });

  it("resumes on another worker and imports each transport exactly once", async () => {
    const env = { CRASH_DB_URL: url, CRASH_WS: ws, CRASH_RUN: runOf(ws, releaseId).id };
    const points = ["before", "inside", "after"] as const;
    // All four load at once; each starts only when the one before it is dead.
    const workers = [
      ...points.map((where, n) => worker(`worker-${n + 1}`, { ...env, CRASH_HANG: `${where}:${keys[n]}` })),
      worker("worker-4", env),
    ];
    await Promise.all(workers.map((w) => w.line("READY", 120_000)));
    const quota = { id: ws, plan: "free" as const, demo: false };
    const kills: string[] = [];
    for (const [n, where] of points.entries()) {
      const w = workers[n] as Worker;
      w.go();
      await w.line(`HANG ${where} ${keys[n]}`, 90_000);
      w.child.kill("SIGKILL");
      const exit = await w.exited;
      expect(exit.code === 0).toBe(false);
      if (where === "before") {
        for (let i = 0; i < 20; i++) expect((await reserveSharedAi(remote.db, quota)).ok).toBe(true);
        expect((await reserveSharedAi(remote.db, quota)).ok).toBe(false);
      }
      if (where === "inside") {
        const rows = await withWorkspace(remote.db, ws, (tx) =>
          tx.select().from(schema.deployments).where(eq(schema.deployments.releaseId, releaseId)),
        );
        expect(rows.map((row) => row.ref)).toEqual(["K4DK900224"]);
      }
      kills.push(`${where}:${n + 1}`);
    }
    expect(kills).toEqual(["before:1", "inside:2", "after:3"]);
    const last = workers[3] as Worker;
    last.go();
    expect(await last.line("DONE", 90_000)).toBe("DONE completed");
    // The last worker picked up the release with two imports done and the third's import already made.
    const lostRetries = last.lines.filter((l) => l.includes("retrying an attempt a stopped worker left"));
    expect(lostRetries.length).toBeGreaterThanOrEqual(1);
    await last.exited;

    const r = await getRelease(remote.db, ws, releaseId);
    expect((await reserveSharedAi(remote.db, quota)).ok).toBe(false);
    expect(r.status).toBe("done");
    expect(r.stages.map((s) => `${s.id}:${s.status}`)).toEqual([
      "validate:passed",
      "plan:passed",
      "deploy-K4P:passed",
      "verify-K4P:passed",
    ]);
    // One import per transport, in the planned order, each under its own key.
    const rows = await withWorkspace(remote.db, ws, (tx) =>
      tx
        .select()
        .from(schema.deployments)
        .where(eq(schema.deployments.releaseId, releaseId))
        .orderBy(asc(schema.deployments.createdAt)),
    );
    expect(rows.map((d) => `${d.ref}:${d.status}`)).toEqual([
      "K4DK900224:deployed",
      "K4DK900231:deployed",
      "K4DK900240:deployed",
    ]);
    expect(rows.map((d) => d.idempotencyKey).sort()).toEqual([...keys].sort());
    const audit = await withWorkspace(remote.db, ws, (tx) =>
      tx
        .select({ action: schema.auditEvents.action, data: schema.auditEvents.data })
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.action, "release.deployed")),
    );
    expect(audit.map((a) => (a.data as { item: string }).item).sort()).toEqual([
      "K4DK900224",
      "K4DK900231",
      "K4DK900240",
    ]);

    // The history: each deploy attempted twice (the killed worker's attempt, then the retry), completed once.
    const history = await withWorkspace(remote.db, ws, (tx) =>
      tx
        .select({ event: schema.workflowEvents.event })
        .from(schema.workflowEvents)
        .where(eq(schema.workflowEvents.runId, runOf(ws, releaseId).id))
        .orderBy(asc(schema.workflowEvents.seq)),
    );
    const events = history.map((h) => h.event as HistoryEvent);
    for (const key of keys) {
      const scheduled = events.find((e) => e.type === "activity_scheduled" && e.key === key);
      expect(scheduled).toBeDefined();
      const seq = (scheduled as { seq: number }).seq;
      const attempts = events
        .filter((e) => e.type === "activity_attempt" && e.seq === seq)
        .map((e) => (e as { attempt: number }).attempt);
      const completed = events.filter((e) => e.type === "activity_completed" && e.seq === seq);
      expect({ key, attempts, completed: completed.length }).toEqual({ key, attempts: [1, 2], completed: 1 });
    }
    // The deploy after the commit was found, not repeated: the retry returned the first import.
    const third = events.find(
      (e) =>
        e.type === "activity_completed" &&
        e.seq ===
          (events.find((x) => x.type === "activity_scheduled" && x.key === keys[2]) as { seq: number }).seq,
    ) as { result: { deploymentId: string } };
    expect(third.result.deploymentId).toBe(rows[2]?.id);
  }, 300_000);
});
