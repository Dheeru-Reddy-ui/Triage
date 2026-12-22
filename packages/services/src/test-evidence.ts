import { createHash } from "node:crypto";
import { changeOfArtifact, type ImpactTest, type LandscapeIndex, testImpact } from "@triage/core";
import { appendAudit, canonical, type Db, schema, type Tx, withWorkspace } from "@triage/db";
import type { ReleaseItem, StageSpec } from "@triage/workflows/release";
import { and, desc, eq, inArray } from "drizzle-orm";
import { ServiceError } from "./errors";
import type { actorOf } from "./principal";
import type { Manifest } from "./releases/manifest";
import type { ApprovalEvidence } from "./releases/service";

const { testImpacts, testCases, testRuns, releases, approvals } = schema;
type Runs = NonNullable<ApprovalEvidence["runs"]>;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export async function freezeTests(
  tx: Tx,
  workspaceId: string,
  releaseId: string,
  idx: LandscapeIndex,
  target: string,
  items: ReleaseItem[],
) {
  const refs = new Map<string, string>();
  const changes = items.flatMap((item) => {
    const change =
      item.kind === "transport"
        ? idx.transports.get(item.ref)
        : changeOfArtifact(idx.landscape, { kind: item.kind, ref: item.ref, version: item.version });
    if (!change) return [];
    for (const i of change.items) refs.set(i.key, item.ref);
    for (const c of change.customizing) refs.set("TABL:" + c.table.toUpperCase(), item.ref);
    return [change];
  });
  const { tests } = testImpact(idx, changes, target);
  if (tests.length > 2000)
    throw new ServiceError(409, "More than 2000 required tests. Split this release.", "conflict");
  if (!tests.length) return [];
  const definitions = tests.map(({ path, ...definition }) => ({
    workspaceId,
    digest: hash(canonical(definition)),
    definition,
  }));
  await tx.insert(testCases).values(definitions).onConflictDoNothing();
  const rows = await tx
    .select({ digest: testCases.digest, id: testCases.id })
    .from(testCases)
    .where(
      and(
        eq(testCases.workspaceId, workspaceId),
        inArray(
          testCases.digest,
          definitions.map((d) => d.digest),
        ),
      ),
    );
  const ids = new Map(rows.map((r) => [r.digest, r.id]));
  const manifest = tests.map(({ id, kind, path }, i) => {
    const digest = definitions[i]?.digest;
    const ref = refs.get(path[0] ?? "");
    if (!ref || !digest || !ids.has(digest)) throw new Error("Incomplete impact snapshot");
    return { ref, id, kind, digest, path };
  });
  await tx.insert(testImpacts).values(
    manifest.map((t) => ({
      workspaceId,
      releaseId,
      caseId: ids.get(t.digest) as string,
      path: t.path,
      itemRef: t.ref,
    })),
  );
  return manifest;
}

export async function latestReport(tx: Tx, workspaceId: string, releaseId: string, manifestHash: string) {
  const [row] = await tx
    .select()
    .from(testRuns)
    .where(
      and(
        eq(testRuns.workspaceId, workspaceId),
        eq(testRuns.releaseId, releaseId),
        eq(testRuns.manifestHash, manifestHash),
      ),
    )
    .orderBy(desc(testRuns.revision))
    .limit(1);
  return row
    ? {
        id: row.id,
        revision: row.revision,
        digest: row.digest,
        format: row.format,
        createdAt: row.createdAt.toISOString(),
        runs: row.runs as Runs,
      }
    : null;
}
async function load(tx: Tx, workspaceId: string, id: string, lock = false) {
  const query = tx
    .select()
    .from(releases)
    .where(and(eq(releases.workspaceId, workspaceId), eq(releases.id, id)));
  const [r] = await (lock ? query.for("update") : query);
  if (!r) throw new ServiceError(404, "No such release", "not_found");
  const stages = (r.stages as StageSpec[]).filter((s) => "role" in s && s.role === "qa").map((s) => s.id);
  const closed =
    stages.length === 0 ||
    !["running", "waiting", "blocked"].includes(r.status) ||
    !r.manifestHash ||
    (
      await tx
        .select({ id: approvals.id })
        .from(approvals)
        .where(and(eq(approvals.releaseId, id), inArray(approvals.stageId, stages)))
        .limit(1)
    ).length > 0;
  return { r, closed };
}

export function releaseTests(db: Db, workspaceId: string, id: string) {
  return withWorkspace(db, workspaceId, async (tx) => {
    const { r, closed } = await load(tx, workspaceId, id);
    const rows = await tx
      .select({ definition: testCases.definition, path: testImpacts.path })
      .from(testImpacts)
      .innerJoin(testCases, eq(testCases.id, testImpacts.caseId))
      .where(and(eq(testImpacts.workspaceId, workspaceId), eq(testImpacts.releaseId, id)));
    const tests = rows
      .map((row) => ({ ...(row.definition as Omit<ImpactTest, "path">), path: row.path as string[] }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const report = r.manifestHash ? await latestReport(tx, workspaceId, id, r.manifestHash) : null;
    return {
      tests,
      report,
      closed,
      manifestHash: r.manifestHash,
      tracked: Boolean((r.manifest as Manifest | null)?.tests),
    };
  });
}

export function importReport(
  db: Db,
  workspaceId: string,
  actor: ReturnType<typeof actorOf>,
  input: {
    releaseId: string;
    manifestHash: string;
    format: "csv" | "junit";
    source: string;
    runs: Runs;
    revision: number;
  },
) {
  const { releaseId, manifestHash, format, runs } = input;
  return withWorkspace(db, workspaceId, async (tx) => {
    const { r, closed } = await load(tx, workspaceId, releaseId, true);
    if (closed || r.manifestHash !== manifestHash)
      throw new ServiceError(409, "Evidence is closed or the manifest changed", "conflict");
    const latest = await latestReport(tx, workspaceId, releaseId, manifestHash);
    const digest = hash(input.source);
    if (latest?.digest === digest) return latest;
    if ((latest?.revision ?? 0) !== input.revision)
      throw new ServiceError(409, "A newer report is available. Refresh before replacing it.", "conflict");
    const required = (r.manifest as Manifest).tests ?? [];
    const relevant = new Set(required.map((t) => t.id));
    if (required.length && !runs.some((run) => relevant.has(run.test)))
      throw new ServiceError(400, "No result matches a required test ID", "bad_request");
    const revision = input.revision + 1;
    const [report] = await tx
      .insert(testRuns)
      .values({ workspaceId, releaseId, manifestHash, actor: actor.actorId, format, digest, revision, runs })
      .returning();
    if (!report) throw new Error("Missing report");
    await appendAudit(tx, workspaceId, {
      ...actor,
      action: "tests.imported",
      subjectType: "release",
      subjectId: releaseId,
      data: { manifestHash, revision, format, digest, reportId: report.id, count: runs.length },
    });
    return { id: report.id, revision, digest, format, runs, createdAt: report.createdAt.toISOString() };
  });
}
