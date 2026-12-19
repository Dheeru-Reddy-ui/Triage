/**
 * The release policy as people edit it (plan P9, ADR-025): the pack a workspace runs is the built-in
 * Rego with the workspace's active versions over it. A change is saved as a draft with the pack's
 * tests run against it, activated only while those tests pass, and backtested against the decisions
 * of the last 90 days first. Versions are never edited or deleted: one goes from draft to active to
 * retired, and the audit chain records each step.
 */
import { createHash } from "node:crypto";
import { appendAudit, type Db, schema, type Tx, withWorkspace } from "@triage/db";
import {
  checkConfig,
  checkPack,
  isPackPath,
  isTestFile,
  layerFiles,
  type PackProblem,
  type PackTestReport,
  type PolicyDecision,
  PolicyError,
  type PolicyInput,
  type ReleasePolicy,
  testFilesOf,
  testPack,
} from "@triage/policies";
import { and, asc, desc, eq, gt, gte, lt, lte, or } from "drizzle-orm";
import { ServiceError } from "../errors";
import type { PolicyEngine } from "./engine";

const { policies, policyDecisions, backtests } = schema;

export interface PolicyContext {
  db: Db;
  engine: PolicyEngine;
  now?: (() => Date) | undefined;
}

export interface PolicyActor {
  type: "user" | "token" | "demo";
  id: string;
  name: string;
}

/** The largest file a version may hold. */
export const MAX_POLICY_BYTES = 128 * 1024;
/** The window a backtest replays by default, and the longest it may. */
export const BACKTEST_DAYS = 90;
const MAX_BACKTEST_DAYS = 366;
/** Decisions read per page while backtesting. */
const PAGE = 1000;
/** Changed decisions a backtest keeps as examples. */
const SAMPLES = 25;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const iso = (d: Date) => d.toISOString();

/** A test report as stored with a version: the counts, the problems and the failures. */
export interface StoredTests {
  ok: boolean;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  problems: PackProblem[];
  failures: Array<{ name: string; file: string; line: number; error?: string | undefined }>;
}

const storedTests = (r: PackTestReport): StoredTests => ({
  ok: r.ok,
  passed: r.passed,
  failed: r.failed,
  skipped: r.skipped,
  durationMs: Math.round(r.durationMs),
  problems: r.problems,
  failures: r.results
    .filter((t) => !t.pass && !t.skipped)
    .slice(0, 50)
    .map((t) => ({
      name: `${t.package}.${t.name}`,
      file: t.file,
      line: t.line,
      ...(t.error ? { error: t.error } : {}),
    })),
});

async function activeLayers(
  tx: Tx,
): Promise<Record<string, { id: string; version: number; source: string }>> {
  const rows = await tx
    .select({ id: policies.id, path: policies.path, version: policies.version, source: policies.source })
    .from(policies)
    .where(eq(policies.status, "active"));
  return Object.fromEntries(rows.map((r) => [r.path, { id: r.id, version: r.version, source: r.source }]));
}

const sourcesOf = (layers: Record<string, { source: string }>) =>
  Object.fromEntries(Object.entries(layers).map(([p, l]) => [p, l.source]));

/** The pack as the workspace runs it: every file, where it comes from, and the pack's hash. */
export async function policyPack(c: PolicyContext, workspaceId: string) {
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const layers = await activeLayers(tx);
    const drafts = await tx
      .select({
        id: policies.id,
        path: policies.path,
        version: policies.version,
        message: policies.message,
        tests: policies.tests,
        createdByName: policies.createdByName,
        createdAt: policies.createdAt,
      })
      .from(policies)
      .where(eq(policies.status, "draft"))
      .orderBy(desc(policies.createdAt))
      .limit(50);
    let hash: string | null = null;
    let problem: string | null = null;
    try {
      hash = c.engine.compile(sourcesOf(layers)).hash;
    } catch (e) {
      if (!(e instanceof PolicyError)) throw e;
      problem = e.message;
    }
    const paths = [...new Set([...Object.keys(c.engine.base), ...Object.keys(layers)])].sort();
    const config = JSON.parse(
      layers["triage/config/data.json"]?.source ?? c.engine.base["triage/config/data.json"] ?? "{}",
    ) as { controls?: Record<string, string> };
    return {
      hash,
      problem,
      controls: config.controls ?? {},
      files: paths.map((path) => {
        const l = layers[path];
        return {
          path,
          test: isTestFile(path),
          builtin: path in c.engine.base,
          policyId: l?.id ?? null,
          version: l?.version ?? null,
          source: l?.source ?? c.engine.base[path] ?? "",
        };
      }),
      drafts: drafts.map((d) => ({
        id: d.id,
        path: d.path,
        version: d.version,
        message: d.message,
        tests: d.tests as StoredTests | null,
        createdBy: d.createdByName,
        createdAt: iso(d.createdAt),
      })),
    };
  });
}

function versionView(r: typeof policies.$inferSelect, withSource: boolean) {
  return {
    id: r.id,
    path: r.path,
    version: r.version,
    status: r.status as "draft" | "active" | "retired",
    sourceHash: r.sourceHash,
    message: r.message,
    tests: r.tests as StoredTests | null,
    createdBy: r.createdByName,
    createdAt: iso(r.createdAt),
    ...(withSource ? { source: r.source } : {}),
  };
}

export async function listPolicyVersions(c: PolicyContext, workspaceId: string, path?: string) {
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const rows = await tx
      .select()
      .from(policies)
      .where(path ? eq(policies.path, path) : undefined)
      .orderBy(asc(policies.path), desc(policies.version))
      .limit(500);
    return rows.map((r) => versionView(r, false));
  });
}

async function mustLoadPolicy(tx: Tx, id: string) {
  const [r] = await tx.select().from(policies).where(eq(policies.id, id)).limit(1);
  if (!r) throw new ServiceError(404, "no such policy version", "not_found");
  return r;
}

export async function getPolicy(c: PolicyContext, workspaceId: string, id: string) {
  return withWorkspace(c.db, workspaceId, async (tx) => versionView(await mustLoadPolicy(tx, id), true));
}

function checkSource(path: string, source: string): string {
  if (!isPackPath(path))
    throw new ServiceError(
      400,
      "a pack file is triage/…/<name>.rego or triage/…/data.json, in lower case",
      "bad_request",
    );
  const text = source.replace(/\r\n/g, "\n");
  if (Buffer.byteLength(text) > MAX_POLICY_BYTES)
    throw new ServiceError(400, `a pack file holds at most ${MAX_POLICY_BYTES / 1024} KiB`, "bad_request");
  if (path.endsWith(".json")) {
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch (e) {
      throw new ServiceError(400, `${path} isn't JSON: ${(e as Error).message}`, "bad_request");
    }
    if (doc === null || typeof doc !== "object" || Array.isArray(doc))
      throw new ServiceError(400, `${path} holds one JSON object`, "bad_request");
  }
  return text;
}

/** The workspace's pack with `path` replaced by `source`, tested. */
/**
 * The pack's tests for a set of layers (with the shipped configuration: they check the pack's
 * logic), and the layers' own configuration checked on its own. Either failing fails the report.
 */
function examine(c: PolicyContext, layers: Record<string, string>, filter?: string): PackTestReport {
  const report = testPack(testFilesOf(layers, c.engine.base), filter);
  const problems = checkConfig(layerFiles(layers, c.engine.base));
  return problems.length ? { ...report, ok: false, problems: [...report.problems, ...problems] } : report;
}

/** The workspace's pack with `path` replaced by `source`, examined. */
function trial(c: PolicyContext, layers: Record<string, { source: string }>, path: string, source: string) {
  const next = { ...sourcesOf(layers), [path]: source };
  return { files: layerFiles(next, c.engine.base), report: examine(c, next) };
}

/** Saves a new version of a pack file as a draft, with the pack's tests run against it. */
export async function createPolicy(
  c: PolicyContext,
  workspaceId: string,
  actor: PolicyActor,
  input: { path: string; source: string; message?: string | undefined },
) {
  const source = checkSource(input.path, input.source);
  const message = input.message?.trim().slice(0, 500) || null;
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const layers = await activeLayers(tx);
    const current = layers[input.path]?.source ?? c.engine.base[input.path];
    if (current === source)
      throw new ServiceError(409, `${input.path} already reads exactly like this`, "conflict");
    const { report } = trial(c, layers, input.path, source);
    const tests = storedTests(report);
    const [last] = await tx
      .select({ version: policies.version })
      .from(policies)
      .where(eq(policies.path, input.path))
      .orderBy(desc(policies.version))
      .limit(1);
    const version = (last?.version ?? 0) + 1;
    const [row] = await tx
      .insert(policies)
      .values({
        workspaceId,
        path: input.path,
        version,
        source,
        sourceHash: sha(source),
        status: "draft",
        tests,
        message,
        createdBy: actor.id,
        createdByName: actor.name,
        createdAt: c.now?.() ?? new Date(),
      })
      .returning();
    if (!row) throw new Error("policy insert returned nothing");
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "policy.drafted",
      subjectType: "policy",
      subjectId: row.id,
      data: {
        path: input.path,
        version,
        sourceHash: row.sourceHash,
        tests: { ok: tests.ok, passed: tests.passed, failed: tests.failed },
      },
    });
    return versionView(row, true);
  });
}

/** Runs the pack's tests with a version in place of its file (a filter picks tests by name). */
export async function testPolicy(c: PolicyContext, workspaceId: string, id: string, filter?: string) {
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const row = await mustLoadPolicy(tx, id);
    const layers = await activeLayers(tx);
    return examine(c, { ...sourcesOf(layers), [row.path]: row.source }, filter?.trim() || undefined);
  });
}

/** Makes a version the file's active one, if the pack still passes its tests with it. */
export async function activatePolicy(c: PolicyContext, workspaceId: string, actor: PolicyActor, id: string) {
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const row = await mustLoadPolicy(tx, id);
    if (row.status === "active") throw new ServiceError(409, "this version is already active", "conflict");
    const layers = await activeLayers(tx);
    const { files, report } = trial(c, layers, row.path, row.source);
    if (!report.ok) {
      const why = report.problems[0]?.message ?? `${report.failed} of the pack's tests fail with it`;
      throw new ServiceError(409, `this version can't be activated: ${why}`, "tests_failed", {
        tests: storedTests(report),
      });
    }
    const policy = c.engine.compile({ ...sourcesOf(layers), [row.path]: row.source });
    const previous = layers[row.path];
    if (previous) await tx.update(policies).set({ status: "retired" }).where(eq(policies.id, previous.id));
    await tx.update(policies).set({ status: "active" }).where(eq(policies.id, row.id));
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "policy.activated",
      subjectType: "policy",
      subjectId: row.id,
      data: {
        path: row.path,
        version: row.version,
        previous: previous?.version ?? null,
        sourceHash: row.sourceHash,
        pack: policy.hash,
        files: Object.keys(files).length,
        tests: { passed: report.passed, failed: report.failed },
      },
    });
    return {
      id: row.id,
      path: row.path,
      version: row.version,
      status: "active" as const,
      packHash: policy.hash,
    };
  });
}

/**
 * Retires the active version of a file: a built-in file reads as shipped again, a file of the
 * workspace's own leaves the pack. Refused when the pack wouldn't compile or pass its tests after.
 */
export async function retirePolicy(c: PolicyContext, workspaceId: string, actor: PolicyActor, id: string) {
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const row = await mustLoadPolicy(tx, id);
    if (row.status !== "active") throw new ServiceError(409, `this version is ${row.status}`, "conflict");
    const layers = await activeLayers(tx);
    const rest = sourcesOf(layers);
    delete rest[row.path];
    const report = examine(c, rest);
    if (!report.ok) {
      const why = report.problems[0]?.message ?? `${report.failed} of the pack's tests fail without it`;
      throw new ServiceError(409, `this version can't be retired: ${why}`, "tests_failed", {
        tests: storedTests(report),
      });
    }
    const policy = c.engine.compile(rest);
    await tx.update(policies).set({ status: "retired" }).where(eq(policies.id, row.id));
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "policy.retired",
      subjectType: "policy",
      subjectId: row.id,
      data: { path: row.path, version: row.version, pack: policy.hash, builtin: row.path in c.engine.base },
    });
    return {
      id: row.id,
      path: row.path,
      version: row.version,
      status: "retired" as const,
      packHash: policy.hash,
    };
  });
}

// --- Decisions -------------------------------------------------------------------------------------

/** A finding as a decision stores it. */
export interface StoredFinding {
  control: string;
  rule: string;
  level?: string | undefined;
  message: string;
  subject?: string | undefined;
}

export interface DecisionQuery {
  releaseId?: string | undefined;
  allow?: boolean | undefined;
  /** Decisions before this one (the previous page's last). */
  before?: string | undefined;
  limit?: number | undefined;
}

export async function listDecisions(c: PolicyContext, workspaceId: string, q: DecisionQuery = {}) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  return withWorkspace(c.db, workspaceId, async (tx) => {
    let cursor: { at: Date; id: string } | undefined;
    if (q.before) {
      const [b] = await tx
        .select({ at: policyDecisions.createdAt, id: policyDecisions.id })
        .from(policyDecisions)
        .where(eq(policyDecisions.id, q.before))
        .limit(1);
      if (!b) throw new ServiceError(400, "no such decision to page from", "bad_request");
      cursor = b;
    }
    const rows = await tx
      .select({
        id: policyDecisions.id,
        releaseId: policyDecisions.releaseId,
        point: policyDecisions.point,
        stageId: policyDecisions.stageId,
        actor: policyDecisions.actorName,
        allow: policyDecisions.allow,
        deny: policyDecisions.deny,
        warn: policyDecisions.warn,
        packHash: policyDecisions.packHash,
        durationMs: policyDecisions.durationMs,
        createdAt: policyDecisions.createdAt,
      })
      .from(policyDecisions)
      .where(
        and(
          q.releaseId ? eq(policyDecisions.releaseId, q.releaseId) : undefined,
          q.allow === undefined ? undefined : eq(policyDecisions.allow, q.allow),
          cursor
            ? or(
                lt(policyDecisions.createdAt, cursor.at),
                and(eq(policyDecisions.createdAt, cursor.at), lt(policyDecisions.id, cursor.id)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(policyDecisions.createdAt), desc(policyDecisions.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    return {
      decisions: page.map((r) => ({
        ...r,
        deny: r.deny as StoredFinding[],
        warn: r.warn as StoredFinding[],
        createdAt: iso(r.createdAt),
      })),
      next: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  });
}

export async function getDecision(c: PolicyContext, workspaceId: string, id: string) {
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const [r] = await tx.select().from(policyDecisions).where(eq(policyDecisions.id, id)).limit(1);
    if (!r) throw new ServiceError(404, "no such decision", "not_found");
    return {
      id: r.id,
      releaseId: r.releaseId,
      point: r.point,
      stageId: r.stageId,
      actor: r.actorName,
      allow: r.allow,
      deny: r.deny as StoredFinding[],
      warn: r.warn as StoredFinding[],
      input: r.input as Record<string, unknown>,
      inputHash: r.inputHash,
      packHash: r.packHash,
      versions: r.versions as Record<string, number>,
      durationMs: r.durationMs,
      createdAt: iso(r.createdAt),
    };
  });
}

// --- Backtests -------------------------------------------------------------------------------------

export interface BacktestSample {
  decisionId: string;
  releaseId: string | null;
  point: string;
  at: string;
  before: { allow: boolean; deny: string[] };
  after: { allow: boolean; deny: string[]; messages: string[] };
  error?: string | undefined;
}

export interface BacktestResult {
  id: string;
  fromAt: string;
  toAt: string;
  packHash: string;
  changes: Array<{ path: string; version: number | null; sourceHash: string }>;
  decisions: number;
  denied: number;
  newlyDenied: number;
  newlyAllowed: number;
  byRule: Record<string, { deny: number; warn: number }>;
  samples: BacktestSample[];
  errors: number;
  durationMs: number;
  createdBy: string | null;
  createdAt: string;
}

const ruleKeys = (fs: unknown) =>
  Array.isArray(fs) ? fs.map((f: { control?: string; rule?: string }) => `${f.control}.${f.rule}`) : [];

/**
 * Replays the decisions of a window (the last 90 days unless given) under the pack with a draft (or
 * any version) in place of its file, and counts what would change.
 */
export async function runBacktest(
  c: PolicyContext,
  workspaceId: string,
  actor: PolicyActor,
  id: string,
  opts: { days?: number | undefined; from?: Date | undefined; to?: Date | undefined } = {},
): Promise<BacktestResult> {
  const started = performance.now();
  const to = opts.to ?? c.now?.() ?? new Date();
  const days = opts.days ?? BACKTEST_DAYS;
  if (!(days > 0 && days <= MAX_BACKTEST_DAYS))
    throw new ServiceError(400, `backtest 1 to ${MAX_BACKTEST_DAYS} days`, "bad_request");
  const from = opts.from ?? new Date(to.getTime() - days * 86_400_000);
  if (!(from < to)) throw new ServiceError(400, "a backtest's window starts before it ends", "bad_request");
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const row = await mustLoadPolicy(tx, id);
    const layers = await activeLayers(tx);
    let candidate: ReleasePolicy;
    try {
      candidate = c.engine.compile({ ...sourcesOf(layers), [row.path]: row.source });
    } catch (e) {
      if (!(e instanceof PolicyError)) throw e;
      throw new ServiceError(400, e.message, "bad_request", { problems: e.problems });
    }
    let decisions = 0;
    let denied = 0;
    let newlyDenied = 0;
    let newlyAllowed = 0;
    let errors = 0;
    const byRule: Record<string, { deny: number; warn: number }> = {};
    const samples: BacktestSample[] = [];
    const count = (key: string, level: "deny" | "warn") => {
      let r = byRule[key];
      if (!r) {
        r = { deny: 0, warn: 0 };
        byRule[key] = r;
      }
      r[level]++;
    };
    // Keyset pages, oldest first: the next page starts after the last decision read.
    let after: { at: Date; id: string } | undefined;
    for (;;) {
      const page = await tx
        .select({
          id: policyDecisions.id,
          releaseId: policyDecisions.releaseId,
          point: policyDecisions.point,
          allow: policyDecisions.allow,
          deny: policyDecisions.deny,
          input: policyDecisions.input,
          createdAt: policyDecisions.createdAt,
        })
        .from(policyDecisions)
        .where(
          and(
            gte(policyDecisions.createdAt, from),
            lte(policyDecisions.createdAt, to),
            after
              ? or(
                  gt(policyDecisions.createdAt, after.at),
                  and(eq(policyDecisions.createdAt, after.at), gt(policyDecisions.id, after.id)),
                )
              : undefined,
          ),
        )
        .orderBy(asc(policyDecisions.createdAt), asc(policyDecisions.id))
        .limit(PAGE);
      for (const d of page) {
        decisions++;
        let now: PolicyDecision;
        let error: string | undefined;
        try {
          now = candidate.decide(d.input as PolicyInput);
        } catch (e) {
          if (!(e instanceof PolicyError)) throw e;
          errors++;
          error = e.message;
          now = { allow: false, deny: [], warn: [] };
        }
        if (!now.allow) denied++;
        for (const f of now.deny) count(`${f.control}.${f.rule}`, "deny");
        for (const f of now.warn) count(`${f.control}.${f.rule}`, "warn");
        const changed = now.allow !== d.allow;
        if (changed) {
          if (d.allow) newlyDenied++;
          else newlyAllowed++;
        }
        if ((changed || error) && samples.length < SAMPLES)
          samples.push({
            decisionId: d.id,
            releaseId: d.releaseId,
            point: d.point,
            at: iso(d.createdAt),
            before: { allow: d.allow, deny: ruleKeys(d.deny) },
            after: {
              allow: now.allow,
              deny: now.deny.map((f) => `${f.control}.${f.rule}`),
              messages: now.deny.map((f) => f.message).slice(0, 5),
            },
            ...(error ? { error } : {}),
          });
      }
      const last = page.at(-1);
      if (page.length < PAGE || !last) break;
      after = { at: last.createdAt, id: last.id };
    }
    const changes = [{ path: row.path, version: row.version, sourceHash: row.sourceHash }];
    const durationMs = Math.round(performance.now() - started);
    const [saved] = await tx
      .insert(backtests)
      .values({
        workspaceId,
        fromAt: from,
        toAt: to,
        packHash: candidate.hash,
        changes,
        decisions,
        denied,
        newlyDenied,
        newlyAllowed,
        byRule,
        samples,
        errors,
        durationMs,
        createdBy: actor.id,
        createdByName: actor.name,
        createdAt: c.now?.() ?? new Date(),
      })
      .returning({ id: backtests.id, createdAt: backtests.createdAt });
    if (!saved) throw new Error("backtest insert returned nothing");
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "policy.backtested",
      subjectType: "policy",
      subjectId: row.id,
      data: {
        backtest: saved.id,
        path: row.path,
        version: row.version,
        from: iso(from),
        to: iso(to),
        decisions,
        newlyDenied,
        newlyAllowed,
        errors,
        durationMs,
      },
    });
    return {
      id: saved.id,
      fromAt: iso(from),
      toAt: iso(to),
      packHash: candidate.hash,
      changes,
      decisions,
      denied,
      newlyDenied,
      newlyAllowed,
      byRule,
      samples,
      errors,
      durationMs,
      createdBy: actor.name,
      createdAt: iso(saved.createdAt),
    };
  });
}

export async function listBacktests(c: PolicyContext, workspaceId: string, limit = 20) {
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const rows = await tx
      .select()
      .from(backtests)
      .orderBy(desc(backtests.createdAt))
      .limit(Math.min(Math.max(limit, 1), 100));
    return rows.map((r) => ({
      id: r.id,
      fromAt: iso(r.fromAt),
      toAt: iso(r.toAt),
      packHash: r.packHash,
      changes: r.changes as BacktestResult["changes"],
      decisions: r.decisions,
      denied: r.denied,
      newlyDenied: r.newlyDenied,
      newlyAllowed: r.newlyAllowed,
      byRule: r.byRule as BacktestResult["byRule"],
      samples: r.samples as BacktestSample[],
      errors: r.errors,
      durationMs: r.durationMs,
      createdBy: r.createdByName,
      createdAt: iso(r.createdAt),
    }));
  });
}

/** Whether a pack's sources compile, with the problems where the editor can show them. */
export function checkSources(c: PolicyContext, layers: Record<string, string>) {
  try {
    return checkPack(layerFiles(layers, c.engine.base));
  } catch (e) {
    if (!(e instanceof PolicyError)) throw e;
    return { ok: false as const, problems: e.problems };
  }
}
