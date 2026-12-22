import { createHash } from "node:crypto";
import { type Candidate, type LandscapeIndex, rankCauses } from "@triage/core";
import { appendAudit, canonical, type Db, schema, withWorkspace } from "@triage/db";
import { and, asc, desc, eq, gte, ilike, lte } from "drizzle-orm";
import { ServiceError } from "./errors";
import type { actorOf } from "./principal";

const { signals, deployments, incidents, anomalies, rootCauses, riskScores } = schema;
const HOUR = 3600000;
export interface SignalBatch {
  program: string;
  system: string;
  kind: "ST22" | "SM21";
  start: string;
  counts: number[];
  line?: number | undefined;
  code: string;
}
export interface WindowResult {
  offset: number;
  peak: number;
  before: number;
  after: number;
  expected: number;
  observed: number;
  z: number;
}
export interface Analysis {
  peak: WindowResult | null;
  windows: WindowResult[];
  anomaly: boolean;
}

// Stable signed feature hashing for local retrieval. No incident text leaves this workspace.
function embed(text: string) {
  const vector = Array<number>(256).fill(0);
  for (const token of new Set(text.toUpperCase().match(/[A-Z0-9_]+/g) ?? [])) {
    const digest = createHash("sha256").update(token).digest();
    const i = digest.readUInt8(0);
    vector[i] = (vector[i] ?? 0) + (digest.readUInt8(1) % 2 ? 1 : -1);
  }
  const length = Math.hypot(...vector) || 1;
  return vector.map((v) => v / length);
}
export function incidentMemory(db: Db, workspaceId: string) {
  return {
    async search(query: string, limit: number) {
      const vector = embed(query);
      const rows = await withWorkspace(db, workspaceId, (tx) =>
        tx
          .select()
          .from(incidents)
          .where(eq(incidents.workspaceId, workspaceId))
          .orderBy(desc(incidents.createdAt))
          .limit(500),
      );
      return rows
        .map((row) => ({
          row,
          score: (row.embedding as number[]).reduce((n, v, i) => n + v * (vector[i] ?? 0), 0),
        }))
        .filter((hit) => hit.score >= 0.15)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(({ row }) => ({
          id: row.id,
          title: row.program,
          date: row.createdAt.toISOString(),
          objects: [row.program],
          summary: row.summary,
        }));
    },
  };
}
export async function ingestSignals(
  db: Db,
  workspaceId: string,
  actor: ReturnType<typeof actorOf>,
  idx: LandscapeIndex,
  input: SignalBatch,
  analyze: (offsets: number[]) => Promise<Analysis>,
  now: Date,
) {
  const { program, system, kind, counts, code } = input;
  const start = Date.parse(input.start);
  const end = start + (counts.length - 1) * HOUR;
  if (start % HOUR || end > now.getTime() || !idx.systems.has(system))
    throw new ServiceError(
      400,
      "Use an existing system and UTC hour buckets through the current hour",
      "bad_request",
    );
  const events = await withWorkspace(db, workspaceId, (tx) =>
    tx
      .select()
      .from(deployments)
      .where(
        and(
          eq(deployments.workspaceId, workspaceId),
          eq(deployments.system, system),
          eq(deployments.status, "deployed"),
          gte(deployments.deployedAt, new Date(start + 72 * HOUR)),
          lte(deployments.deployedAt, new Date(Math.min(now.getTime(), end + HOUR - 1))),
        ),
      )
      .orderBy(asc(deployments.deployedAt)),
  );
  const offsets = [...new Set(events.map((d) => Math.floor((d.deployedAt.getTime() - start) / HOUR)))];
  if (offsets.length > 24) throw new ServiceError(400, "Use a smaller deployment window", "bad_request");
  const analysis = await analyze(offsets);
  const peak = analysis.peak;
  const expectedOffsets = offsets.length ? offsets : [counts.length - 1];
  const best = analysis.windows.reduce<WindowResult | null>((a, b) => (!a || b.z > a.z ? b : a), null);
  if (
    !peak ||
    !best ||
    canonical(peak) !== canonical(best) ||
    analysis.anomaly !== (peak.z >= 5 && peak.observed >= 8) ||
    analysis.windows.length !== expectedOffsets.length ||
    analysis.windows.some(
      (w, i) =>
        w.offset !== expectedOffsets[i] ||
        w.peak < w.offset ||
        w.peak >= w.offset + 24 ||
        counts[w.peak] !== w.observed ||
        w.expected < 0 ||
        w.before < 0 ||
        w.after < 0,
    )
  )
    throw new ServiceError(503, "Inconsistent anomaly response", "unavailable");
  const at = new Date(Math.min(now.getTime(), start + ((peak?.peak ?? 0) + 1) * HOUR - 1)).toISOString();
  const candidates =
    peak && analysis.anomaly
      ? rankCauses(
          idx,
          system,
          events.map((d) => ({
            id: d.id,
            releaseId: d.releaseId,
            ref: d.ref,
            at: d.deployedAt.toISOString(),
          })),
          { program, at, line: input.line ?? null, code },
        )
      : [];
  const comparisons = events.map((d) => ({
    ref: d.ref,
    releaseId: d.releaseId,
    offset: Math.floor((d.deployedAt.getTime() - start) / HOUR),
  }));
  const base = { workspaceId, program, system };
  return withWorkspace(db, workspaceId, async (tx) => {
    const buckets = counts.map((count, i) => ({
      ...base,
      kind,
      code,
      count,
      hour: new Date(start + i * HOUR),
      line: analysis.anomaly && i === peak?.peak ? (input.line ?? null) : null,
      createdAt: now,
    }));
    await tx.insert(signals).values(buckets).onConflictDoNothing();
    const rows = await tx
      .select()
      .from(signals)
      .where(
        and(
          eq(signals.workspaceId, workspaceId),
          eq(signals.system, system),
          eq(signals.program, program),
          eq(signals.kind, kind),
          eq(signals.code, code),
          gte(signals.hour, new Date(start)),
          lte(signals.hour, new Date(end)),
        ),
      )
      .orderBy(asc(signals.hour));
    // A count recorded while its hour was still running can grow until one arrives after the hour
    // ends. The database refuses any other change to a signal.
    for (const [i, row] of rows.entries()) {
      const next = buckets[i];
      const ends = row.hour.getTime() + HOUR;
      if (!next || row.createdAt.getTime() >= ends || next.count < row.count) continue;
      if (next.count === row.count && now.getTime() < ends) continue;
      const [revised] = await tx
        .update(signals)
        .set({ count: next.count, line: next.line ?? row.line, createdAt: now })
        .where(
          and(eq(signals.id, row.id), eq(signals.count, row.count), eq(signals.createdAt, row.createdAt)),
        )
        .returning();
      if (revised) rows[i] = revised;
    }
    if (
      rows.length !== counts.length ||
      rows.some((row, i) => {
        const line = buckets[i]?.line;
        return row.count !== counts[i] || (line != null && row.line != null && row.line !== line);
      })
    )
      throw new ServiceError(409, "Conflicting program hour already recorded", "conflict");
    const result = { analysis, comparisons };
    if (!analysis.anomaly || !peak) return { ...result, incidentId: null };
    const signalId = rows[peak.peak]?.id;
    if (!signalId) throw new ServiceError(503, "Invalid spike position", "unavailable");
    const [created] = await tx
      .insert(anomalies)
      .values({ ...base, signalId, analysis: result })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      const [existing] = await tx
        .select({ id: incidents.id })
        .from(incidents)
        .innerJoin(anomalies, eq(anomalies.id, incidents.anomalyId))
        .where(eq(anomalies.signalId, signalId));
      if (!existing) throw new ServiceError(409, "Refresh incident history", "conflict");
      return { ...result, incidentId: existing.id };
    }
    const lead = candidates[0];
    const summary =
      kind +
      " " +
      code +
      " in " +
      program +
      " on " +
      system +
      (lead
        ? " correlated with " + lead.ref + " " + lead.object + " line " + lead.line
        : " without a matching deployment");
    const [incident] = await tx
      .insert(incidents)
      .values({ ...base, anomalyId: created.id, summary, embedding: embed(summary) })
      .returning();
    if (!incident) throw new Error("Missing incident");
    if (candidates.length)
      await tx.insert(rootCauses).values(
        candidates.map((candidate, i) => ({
          workspaceId,
          incidentId: incident.id,
          rank: i + 1,
          candidate,
          releaseId: candidate.releaseId,
        })),
      );
    await appendAudit(tx, workspaceId, {
      ...actor,
      action: "incident.detected",
      subjectType: "incident",
      subjectId: incident.id,
      data: { system, program, kind, signalId },
    });
    return { ...result, incidentId: incident.id };
  });
}
export function listIncidents(db: Db, workspaceId: string, id?: string, search?: string) {
  return withWorkspace(db, workspaceId, (tx) =>
    tx
      .select({
        id: incidents.id,
        program: incidents.program,
        system: incidents.system,
        summary: incidents.summary,
        kind: signals.kind,
        hour: signals.hour,
        detail: anomalies.analysis,
      })
      .from(incidents)
      .innerJoin(anomalies, eq(anomalies.id, incidents.anomalyId))
      .innerJoin(signals, eq(signals.id, anomalies.signalId))
      .where(
        and(
          eq(incidents.workspaceId, workspaceId),
          id ? eq(incidents.id, id) : undefined,
          search ? ilike(incidents.summary, "%" + search.replace(/[\\%_]/g, "\\$&") + "%") : undefined,
        ),
      )
      .orderBy(desc(signals.hour))
      .limit(100),
  );
}
export async function rootCause(db: Db, workspaceId: string, id: string) {
  const [row] = await listIncidents(db, workspaceId, id);
  if (!row) throw new ServiceError(404, "No such incident", "not_found");
  const candidates = await withWorkspace(db, workspaceId, async (tx) => {
    const rows = await tx
      .select()
      .from(rootCauses)
      .where(and(eq(rootCauses.workspaceId, workspaceId), eq(rootCauses.incidentId, id)))
      .orderBy(asc(rootCauses.rank));
    return rows.map((r) => r.candidate as Candidate);
  });
  const top = candidates[0];
  const live =
    top?.exact &&
    top.votes >= 2 &&
    (await withWorkspace(db, workspaceId, async (tx) => {
      const [latest] = await tx
        .select({ at: deployments.deployedAt, release: deployments.releaseId })
        .from(deployments)
        .where(
          and(
            eq(deployments.workspaceId, workspaceId),
            eq(deployments.system, row.system),
            eq(deployments.status, "deployed"),
          ),
        )
        .orderBy(desc(deployments.deployedAt), desc(deployments.createdAt))
        .limit(1);
      if (latest?.release !== top.releaseId) return false;
      const [current] = await tx
        .select({ id: deployments.id })
        .from(deployments)
        .where(
          and(
            eq(deployments.workspaceId, workspaceId),
            eq(deployments.system, row.system),
            eq(deployments.id, top.id),
            eq(deployments.status, "deployed"),
            eq(deployments.releaseId, top.releaseId),
            eq(deployments.ref, top.ref),
          ),
        );
      return Boolean(current);
    }));
  return {
    ...row,
    hour: row.hour.toISOString(),
    candidates,
    rollback: live ? top.releaseId : null,
    proposal: live
      ? "Roll back the affected release and verify the program's error rate."
      : top
        ? "Prepare a hotfix in " + top.object + " near line " + top.line + " and run impacted tests."
        : "Inspect the program and capture a dump line before taking action.",
  };
}
export async function recordRisk(
  db: Db,
  workspaceId: string,
  change: string,
  target: string,
  input: unknown,
  score: { p: number; lower: number; upper: number; version: string; drivers: unknown },
) {
  const fingerprint = createHash("sha256").update(canonical(input)).digest("hex");
  await withWorkspace(db, workspaceId, (tx) =>
    tx
      .insert(riskScores)
      .values({
        workspaceId,
        change,
        target,
        fingerprint,
        version: score.version,
        p: score.p,
        lower: score.lower,
        upper: score.upper,
        shap: score.drivers,
        features: input,
      })
      .onConflictDoNothing(),
  );
}
