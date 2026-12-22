/**
 * Releases as people and the API use them (plan P8): build one, submit it (the workflow starts),
 * decide its approvals, override a block or a window with a justification, delegate, cancel, roll
 * back, and read its evidence. The workflow is the source of truth for progress; these functions
 * check who may do what, record it, and signal the workflow.
 */
import { createHash } from "node:crypto";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import { type Landscape, type LandscapeIndex, routes } from "@triage/core";
import { appendAudit, canonical, type Db, schema, type Tx, withWorkspace } from "@triage/db";
import type { RunRef } from "@triage/workflows/engine";
import {
  checkStages,
  defaultStages,
  ITEM_KINDS,
  type ItemKind,
  RELEASE_REVISION,
  type ReleaseInput,
  type ReleaseItem,
  type RollbackInput,
  type StageSpec,
} from "@triage/workflows/release";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { ServiceError } from "../errors";
import { decideAndRecord, denialMessage, type PolicyEngine, type RecordedDecision } from "../policy/engine";
import { buildInput } from "../policy/input";
import { personOf } from "../policy/people";
import { freezeTests, latestReport } from "../test-evidence";
import { type LinkClaims, readLink } from "./links";
import { manifestHash, manifestOf } from "./manifest";
import {
  type StoredSignature,
  signingOptions,
  storedSignature,
  verifySigned,
  type WebAuthnSettings,
} from "./passkeys";
import { artifactOf } from "./targets";

const {
  releases,
  releaseItems,
  releaseStages,
  approvalRequests,
  approvals,
  overrides,
  deployments,
  rollbacks,
  notifications,
  policyDecisions,
} = schema;

/** What starts and signals workflows: TRiage's engine, or a Temporal client behind the same calls. */
export interface WorkflowClient {
  start(ref: RunRef, type: string, input: unknown): Promise<boolean>;
  signal(ref: RunRef, name: string, payload: unknown): Promise<void>;
  history?(ref: RunRef): Promise<unknown[]>;
}

export interface ReleaseContext {
  prepare?: ((system: string) => Promise<void>) | undefined;
  db: Db;
  workflows: WorkflowClient;
  landscape: () => LandscapeIndex;
  now?: (() => Date) | undefined;
  /**
   * The release policy (P9, ADR-025). With it, approvals and overrides are decided by the
   * workspace's pack, and new releases get a policy stage before production.
   */
  policy?: PolicyEngine | undefined;
  /** Passkey-signed approvals (P9): the web app's relying party. Without it, approvals aren't signed. */
  webauthn?: WebAuthnSettings | undefined;
}

export interface Actor {
  type: "user" | "token" | "demo";
  id: string;
  name: string;
  /** The role the request acts with (a demo persona's role in a demo workspace). */
  role?: string | undefined;
}

export const runOf = (workspaceId: string, releaseId: string): RunRef => ({
  workspaceId,
  id: `release:${releaseId}`,
});
const TERMINAL = new Set(["done", "rejected", "rolled_back", "rollback_failed", "cancelled"]);

/** The release route to `production`: the test system before it, then production. */
export function releaseRoute(L: Landscape, production: string): { test: string; production: string } {
  const roleOf = (sid: string) => L.systems.find((s) => s.sid === sid)?.role;
  if (!roleOf(production)) throw new ServiceError(404, `no system ${production}`, "not_found");
  for (const r of routes(L)) {
    const i = r.systems.indexOf(production);
    const before = i > 0 ? r.systems.slice(0, i).filter((sid) => roleOf(sid) !== "DEV") : [];
    const test = before.at(-1);
    if (test) return { test, production };
  }
  throw new ServiceError(400, `${production} has no test system before it on its route`, "bad_request");
}

export interface NewRelease {
  name: string;
  kind: "normal" | "urgent";
  production?: string | undefined;
  items: Array<{ kind: ItemKind; ref: string; version?: string | undefined }>;
  stages?: StageSpec[] | undefined;
  plannedFor?: string | undefined;
  /** Submit right away (default), or keep it a draft to add items first. */
  submit?: boolean | undefined;
  via: "ui" | "api" | "autopilot";
}

function checkItems(idx: LandscapeIndex, items: NewRelease["items"]): ReleaseItem[] {
  if (items.length === 0) throw new ServiceError(400, "a release ships at least one item", "bad_request");
  if (items.length > 60) throw new ServiceError(400, "a release ships at most 60 items", "bad_request");
  const seen = new Set<string>();
  return items.map((i, n) => {
    const key = `${i.kind}|${i.ref}`;
    if (seen.has(key)) throw new ServiceError(400, `${i.ref} is in the release twice`, "bad_request");
    seen.add(key);
    if (!ITEM_KINDS.includes(i.kind))
      throw new ServiceError(400, `unknown item kind ${i.kind}`, "bad_request");
    if (i.kind === "transport") {
      if (!idx.transports.has(i.ref)) throw new ServiceError(404, `unknown transport ${i.ref}`, "not_found");
      return { id: String(n), kind: i.kind, ref: i.ref };
    }
    const a = artifactOf(i.kind, i.ref);
    if (!a) throw new ServiceError(404, `unknown ${i.kind.replace("_", " ")} ${i.ref}`, "not_found");
    if (!a.versions.some((v) => v.version === i.version))
      throw new ServiceError(
        400,
        `${i.ref} has no version ${i.version ?? "(none given)"}; it has ${a.versions.map((v) => v.version).join(", ")}`,
        "bad_request",
      );
    return { id: String(n), kind: i.kind, ref: i.ref, version: i.version };
  });
}

export async function createRelease(
  c: ReleaseContext,
  workspaceId: string,
  actor: Actor,
  input: NewRelease,
): Promise<{ id: string }> {
  const idx = c.landscape();
  const name = input.name.trim();
  if (!name || name.length > 120)
    throw new ServiceError(400, "name the release in 1 to 120 characters", "bad_request");
  const route = releaseRoute(idx.landscape, input.production ?? "K4P");
  const items = checkItems(idx, input.items);
  const stages = input.stages ?? defaultStages(input.kind, route, { policy: c.policy !== undefined });
  if (stages.length > 30) throw new ServiceError(400, "a release has at most 30 stages", "bad_request");
  const problems = checkStages(stages);
  for (const st of stages) {
    const sid = "system" in st ? st.system : "target" in st ? st.target : undefined;
    if (sid !== undefined && !idx.systems.has(sid))
      problems.push(`${st.id} names ${sid}, which isn't a system here`);
  }
  if (problems.length)
    throw new ServiceError(400, `the stages can't run: ${problems.join("; ")}`, "bad_request");
  const id = await withWorkspace(c.db, workspaceId, async (tx) => {
    const [r] = await tx
      .insert(releases)
      .values({
        workspaceId,
        name,
        kind: input.kind,
        status: "draft",
        route,
        stages,
        plannedFor: input.plannedFor ? new Date(input.plannedFor) : null,
        createdBy: actor.id,
        createdByName: actor.name,
        via: input.via,
      })
      .returning({ id: releases.id });
    if (!r) throw new Error("release insert returned nothing");
    await tx.insert(releaseItems).values(
      items.map((i, n) => ({
        workspaceId,
        releaseId: r.id,
        position: n,
        kind: i.kind,
        ref: i.ref,
        version: i.version ?? null,
        title: titleOf(idx, i),
      })),
    );
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "release.created",
      subjectType: "release",
      subjectId: r.id,
      data: { name, kind: input.kind, items: items.map((i) => i.ref), via: input.via },
    });
    return r.id;
  });
  if (input.submit !== false) await submitRelease(c, workspaceId, actor, id);
  return { id };
}

function titleOf(idx: LandscapeIndex, i: ReleaseItem): string | null {
  if (i.kind === "transport") return idx.transports.get(i.ref)?.description ?? null;
  return artifactOf(i.kind, i.ref)?.title ?? null;
}

export async function addItems(
  c: ReleaseContext,
  workspaceId: string,
  actor: Actor,
  releaseId: string,
  items: NewRelease["items"],
): Promise<void> {
  const idx = c.landscape();
  await withWorkspace(c.db, workspaceId, async (tx) => {
    const r = await mustLoad(tx, releaseId, true);
    if (r.status !== "draft")
      throw new ServiceError(409, "items can only be added to a draft release", "conflict");
    const have = await tx.select().from(releaseItems).where(eq(releaseItems.releaseId, releaseId));
    const all = checkItems(idx, [
      ...have.map((h) => ({ kind: h.kind as ItemKind, ref: h.ref, version: h.version ?? undefined })),
      ...items,
    ]);
    const add = all.slice(have.length);
    await tx.insert(releaseItems).values(
      add.map((i, n) => ({
        workspaceId,
        releaseId,
        position: have.length + n,
        kind: i.kind,
        ref: i.ref,
        version: i.version ?? null,
        title: titleOf(idx, i),
      })),
    );
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "release.items_added",
      subjectType: "release",
      subjectId: releaseId,
      data: { items: add.map((i) => i.ref) },
    });
  });
}

async function mustLoad(tx: Tx, releaseId: string, lock = false) {
  const query = tx.select().from(releases).where(eq(releases.id, releaseId)).limit(1);
  const [r] = await (lock ? query.for("update") : query);
  if (!r) throw new ServiceError(404, "no such release", "not_found");
  return r;
}

/** Freezes the manifest, lays out the stages and starts the workflow. */
export async function submitRelease(
  c: ReleaseContext,
  workspaceId: string,
  actor: Actor,
  releaseId: string,
): Promise<void> {
  if (c.prepare) {
    const draft = await withWorkspace(c.db, workspaceId, (tx) => mustLoad(tx, releaseId));
    if (draft.status === "draft") await c.prepare((draft.route as { production: string }).production);
  }
  const input = await withWorkspace(c.db, workspaceId, async (tx) => {
    const r = await mustLoad(tx, releaseId, true);
    if (r.status !== "draft")
      throw new ServiceError(409, `the release is ${r.status}, not a draft`, "conflict");
    const rows = await tx
      .select()
      .from(releaseItems)
      .where(eq(releaseItems.releaseId, releaseId))
      .orderBy(asc(releaseItems.position));
    const items: ReleaseItem[] = rows.map((i) => ({
      id: i.id,
      kind: i.kind as ItemKind,
      ref: i.ref,
      version: i.version ?? undefined,
    }));
    const stages = r.stages as StageSpec[];
    const target = (r.route as { production: string }).production;
    const manifest = manifestOf({
      tests: await freezeTests(tx, workspaceId, r.id, c.landscape(), target, items),
      id: r.id,
      name: r.name,
      kind: r.kind as "normal" | "urgent",
      route: r.route as { test: string; production: string },
      items,
      stages,
    });
    const hash = manifestHash(manifest);
    await tx.insert(releaseStages).values(
      stages.map((s, n) => ({
        workspaceId,
        releaseId,
        stageId: s.id,
        position: n,
        kind: s.kind,
        status: "pending",
      })),
    );
    await tx
      .update(releases)
      .set({
        manifest,
        manifestHash: hash,
        status: "running",
        submittedAt: c.now?.() ?? new Date(),
        updatedAt: c.now?.() ?? new Date(),
      })
      .where(eq(releases.id, releaseId));
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "release.submitted",
      subjectType: "release",
      subjectId: releaseId,
      data: { manifestHash: hash },
    });
    return {
      releaseId,
      name: r.name,
      kind: r.kind as "normal" | "urgent",
      items,
      stages,
      manifestHash: hash,
      revision: RELEASE_REVISION,
    } satisfies ReleaseInput;
  });
  await c.workflows.start(runOf(workspaceId, releaseId), "release", input);
}

export interface ReleaseSummary {
  id: string;
  name: string;
  kind: string;
  status: string;
  items: number;
  /** The stage the release is at: the first that isn't done. */
  current: { id: string; kind: string; status: string } | null;
  plannedFor: string | null;
  createdBy: string | null;
  via: string;
  createdAt: string;
  finishedAt: string | null;
}

export async function listReleases(db: Db, workspaceId: string, limit = 100): Promise<ReleaseSummary[]> {
  return withWorkspace(db, workspaceId, async (tx) => {
    const rs = await tx.select().from(releases).orderBy(desc(releases.createdAt)).limit(limit);
    if (rs.length === 0) return [];
    const ids = rs.map((r) => r.id);
    const items = await tx
      .select({ releaseId: releaseItems.releaseId })
      .from(releaseItems)
      .where(inArray(releaseItems.releaseId, ids));
    const stages = await tx
      .select()
      .from(releaseStages)
      .where(inArray(releaseStages.releaseId, ids))
      .orderBy(asc(releaseStages.position));
    return rs.map((r) => {
      const mine = stages.filter((s) => s.releaseId === r.id);
      const cur = mine.find((s) => !["passed", "skipped", "overridden"].includes(s.status)) ?? null;
      return {
        id: r.id,
        name: r.name,
        kind: r.kind,
        status: r.status,
        items: items.filter((i) => i.releaseId === r.id).length,
        current: cur ? { id: cur.stageId, kind: cur.kind, status: cur.status } : null,
        plannedFor: r.plannedFor?.toISOString() ?? null,
        createdBy: r.createdByName,
        via: r.via,
        createdAt: r.createdAt.toISOString(),
        finishedAt: r.finishedAt?.toISOString() ?? null,
      };
    });
  });
}

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

export async function getRelease(db: Db, workspaceId: string, releaseId: string) {
  return withWorkspace(db, workspaceId, async (tx) => {
    const r = await mustLoad(tx, releaseId);
    // One after another: a transaction is one connection, which runs one query at a time.
    const items = await tx
      .select()
      .from(releaseItems)
      .where(eq(releaseItems.releaseId, releaseId))
      .orderBy(asc(releaseItems.position));
    const stages = await tx
      .select()
      .from(releaseStages)
      .where(eq(releaseStages.releaseId, releaseId))
      .orderBy(asc(releaseStages.position));
    const requests = await tx
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.releaseId, releaseId));
    const decisions = await tx
      .select()
      .from(approvals)
      .where(eq(approvals.releaseId, releaseId))
      .orderBy(asc(approvals.createdAt));
    const overs = await tx
      .select()
      .from(overrides)
      .where(eq(overrides.releaseId, releaseId))
      .orderBy(asc(overrides.createdAt));
    const deps = await tx
      .select()
      .from(deployments)
      .where(eq(deployments.releaseId, releaseId))
      .orderBy(asc(deployments.deployedAt), asc(deployments.createdAt));
    const backs = await tx
      .select()
      .from(rollbacks)
      .where(eq(rollbacks.releaseId, releaseId))
      .orderBy(asc(rollbacks.at));
    const notes = await tx
      .select()
      .from(notifications)
      .where(eq(notifications.releaseId, releaseId))
      .orderBy(desc(notifications.createdAt))
      .limit(50);
    const policy = await tx
      .select({
        id: policyDecisions.id,
        point: policyDecisions.point,
        stageId: policyDecisions.stageId,
        actor: policyDecisions.actorName,
        allow: policyDecisions.allow,
        deny: policyDecisions.deny,
        warn: policyDecisions.warn,
        packHash: policyDecisions.packHash,
        createdAt: policyDecisions.createdAt,
      })
      .from(policyDecisions)
      .where(eq(policyDecisions.releaseId, releaseId))
      .orderBy(desc(policyDecisions.createdAt))
      .limit(50);
    const specs = r.stages as StageSpec[];
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      status: r.status,
      route: r.route as { test: string; production: string },
      manifestHash: r.manifestHash,
      plannedFor: iso(r.plannedFor),
      createdBy: r.createdByName,
      createdById: r.createdBy,
      via: r.via,
      createdAt: iso(r.createdAt),
      submittedAt: iso(r.submittedAt),
      finishedAt: iso(r.finishedAt),
      items: items.map((i) => ({ id: i.id, kind: i.kind, ref: i.ref, version: i.version, title: i.title })),
      stages: stages.map((s) => {
        const spec = specs.find((x) => x.id === s.stageId);
        const req = requests.find((q) => q.stageId === s.stageId);
        return {
          id: s.stageId,
          kind: s.kind,
          status: s.status,
          detail: (s.detail as Record<string, unknown> | null) ?? null,
          startedAt: iso(s.startedAt),
          endedAt: iso(s.endedAt),
          spec: spec ?? null,
          request: req
            ? {
                role: req.role,
                dueAt: iso(req.dueAt),
                afterDeploy: req.afterDeploy,
                escalations: req.escalations,
                escalatedTo: req.escalatedTo,
                delegatedTo: req.delegatedTo,
                status: req.status,
              }
            : null,
        };
      }),
      approvals: decisions.map((a) => ({
        id: a.id,
        stageId: a.stageId,
        decision: a.decision,
        actor: a.actorName,
        actorId: a.actorId,
        role: a.role,
        via: a.via,
        manifestHash: a.manifestHash,
        comment: a.comment,
        counted: a.counted,
        signed: a.assertion !== null,
        evidence: (a.evidence as ApprovalEvidence | null) ?? null,
        at: iso(a.createdAt),
      })),
      policy: policy.map((d) => ({
        id: d.id,
        point: d.point,
        stageId: d.stageId,
        actor: d.actor,
        allow: d.allow,
        deny: d.deny as PolicyFindingView[],
        warn: d.warn as PolicyFindingView[],
        packHash: d.packHash,
        at: iso(d.createdAt),
      })),
      overrides: overs.map((o) => ({
        id: o.id,
        stageId: o.stageId,
        kind: o.kind,
        actor: o.actorName,
        justification: o.justification,
        at: iso(o.createdAt),
      })),
      deployments: deps.map((d) => ({
        id: d.id,
        itemId: d.itemId,
        system: d.system,
        kind: d.kind,
        ref: d.ref,
        version: d.version,
        status: d.status,
        rc: d.rc,
        message: d.message,
        at: iso(d.deployedAt),
        rolledBackAt: iso(d.rolledBackAt),
      })),
      rollbacks: backs.map((b) => ({
        id: b.id,
        deploymentId: b.deploymentId,
        at: iso(b.at),
        restored: (b.result as { restored?: unknown } | null)?.restored ?? null,
      })),
      notifications: notes.map((n) => ({
        channel: n.channel,
        recipient: n.recipient,
        subject: n.subject,
        status: n.status,
        error: n.error,
        at: iso(n.createdAt),
      })),
    };
  });
}

export type ReleaseDetail = Awaited<ReturnType<typeof getRelease>>;

/** Approval stages waiting for a role (or delegated to a person), for the inbox. */
export async function openApprovals(db: Db, workspaceId: string, actor: Actor) {
  return withWorkspace(db, workspaceId, async (tx) => {
    const reqs = await tx
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.status, "open"))
      .orderBy(asc(approvalRequests.dueAt));
    if (reqs.length === 0) return [];
    const rs = await tx
      .select()
      .from(releases)
      .where(inArray(releases.id, [...new Set(reqs.map((q) => q.releaseId))]));
    return reqs
      .filter((q) => actor.role === "admin" || q.role === actor.role || q.delegatedTo === actor.id)
      .flatMap((q) => {
        const r = rs.find((x) => x.id === q.releaseId);
        if (!r || TERMINAL.has(r.status)) return [];
        return [
          {
            releaseId: r.id,
            releaseName: r.name,
            kind: r.kind,
            stageId: q.stageId,
            role: q.role,
            dueAt: q.dueAt.toISOString(),
            afterDeploy: q.afterDeploy,
            escalations: q.escalations,
          },
        ];
      });
  });
}

/** A finding as the release page and the API show it. */
export interface PolicyFindingView {
  control: string;
  rule: string;
  level?: string | undefined;
  message: string;
  subject?: string | undefined;
}

/** What an approver attaches for the test-evidence control: test runs and their results, a link. */
export interface ApprovalEvidence {
  reportId?: string | undefined;
  digest?: string | undefined;
  runs?: Array<{ test: string; result: "passed" | "failed" | "skipped" }> | undefined;
  link?: string | undefined;
}

export interface Decision {
  stageId: string;
  decision: "approve" | "reject";
  manifestHash: string;
  comment?: string | undefined;
  via: "ui" | "phone" | "slack" | "teams" | "email" | "api";
  evidence?: ApprovalEvidence | undefined;
  /** The approver's passkey assertion over the manifest (see signingOptions). */
  assertion?: AuthenticationResponseJSON | undefined;
}

/** Evidence as stored: trimmed, checked, at most 200 runs. */
export function checkEvidence(e: ApprovalEvidence | undefined): ApprovalEvidence | null {
  if (!e) return null;
  const runs = (e.runs ?? []).map((r) => ({ test: r.test.trim(), result: r.result }));
  if (new Set(runs.map((r) => r.test)).size !== runs.length)
    throw new ServiceError(400, "Duplicate test IDs", "bad_request");
  if (runs.length > 200) throw new ServiceError(400, "attach at most 200 test runs", "bad_request");
  if (runs.some((r) => !r.test || r.test.length > 200))
    throw new ServiceError(400, "name each test run's test in 1 to 200 characters", "bad_request");
  const link = e.link?.trim();
  if (link) {
    let url: URL | undefined;
    try {
      url = new URL(link);
    } catch {
      url = undefined;
    }
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || link.length > 500)
      throw new ServiceError(
        400,
        "the evidence link is an http(s) address of at most 500 characters",
        "bad_request",
      );
  }
  if (runs.length === 0 && !link) return null;
  return { ...(runs.length ? { runs } : {}), ...(link ? { link } : {}) };
}

/** Throws a policy denial, with its findings, once the transaction that recorded it has committed. */
function refuse(d: RecordedDecision): never {
  throw new ServiceError(403, denialMessage(d), "policy_denied", {
    decision: d.id,
    deny: d.deny,
    warn: d.warn,
  });
}

/** Records an approval or a rejection and hands it to the workflow. */
export async function decide(
  c: ReleaseContext,
  workspaceId: string,
  actor: Actor,
  releaseId: string,
  d: Decision,
): Promise<{ approvalId: string; policy?: { decision: string; warn: PolicyFindingView[] } | undefined }> {
  let evidence = checkEvidence(d.evidence);
  const done = await withWorkspace(c.db, workspaceId, async (tx) => {
    const r = await mustLoad(tx, releaseId, true);
    if (TERMINAL.has(r.status) || r.status === "draft")
      throw new ServiceError(409, `the release is ${r.status}`, "conflict");
    const spec = (r.stages as StageSpec[]).find((s) => s.id === d.stageId);
    if (!spec || (spec.kind !== "approval" && spec.kind !== "post_review"))
      throw new ServiceError(404, `no approval stage ${d.stageId}`, "not_found");
    const [stage] = await tx
      .select()
      .from(releaseStages)
      .where(and(eq(releaseStages.releaseId, releaseId), eq(releaseStages.stageId, d.stageId)));
    if (stage?.status !== "waiting")
      throw new ServiceError(
        409,
        `${d.stageId} isn't waiting for a decision (it is ${stage?.status ?? "missing"})`,
        "conflict",
      );
    const [req] = await tx
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.releaseId, releaseId), eq(approvalRequests.stageId, d.stageId)));
    const mayDecide =
      actor.role === spec.role ||
      actor.role === "admin" ||
      (req?.delegatedTo !== null && req?.delegatedTo === actor.id);
    if (!mayDecide)
      throw new ServiceError(
        403,
        `this stage needs the ${spec.role.replace("_", " ")} role${req?.delegatedTo ? " or its delegate" : ""}`,
        "forbidden",
      );
    if (d.manifestHash !== r.manifestHash)
      throw new ServiceError(
        409,
        "the release changed since you looked at it: reload it before deciding",
        "conflict",
      );
    if (spec.role === "qa" && d.decision === "approve") {
      const report = await latestReport(tx, workspaceId, releaseId, d.manifestHash);
      if (report?.id !== d.evidence?.reportId)
        throw new ServiceError(409, "Review the current test report before approving", "conflict");
      if (report) {
        if (evidence?.runs?.length)
          throw new ServiceError(400, "Use the imported report without manual runs", "bad_request");
        evidence = { ...evidence, runs: report.runs, reportId: report.id, digest: report.digest };
      }
    }
    const at = c.now?.() ?? new Date();
    let signature: StoredSignature | undefined;
    if (d.assertion) {
      if (!c.webauthn)
        throw new ServiceError(400, "this server doesn't take passkey-signed approvals", "bad_request");
      if (actor.type === "token")
        throw new ServiceError(403, "an API token can't sign an approval", "forbidden");
      signature = await verifySigned(tx, c.webauthn, {
        userId: actor.id,
        releaseId,
        manifestHash: d.manifestHash,
        response: d.assertion,
      });
    }
    // The policy decides approvals; a rejection stops the release, and stopping is always allowed.
    let policy: RecordedDecision | undefined;
    if (c.policy && d.decision === "approve") {
      const by = personOf({ ...actor, role: actor.role ?? spec.role });
      const input = await buildInput(tx, {
        workspaceId,
        releaseId,
        idx: c.landscape(),
        now: at,
        point: "approve",
        actor: by,
        approval: {
          stage: d.stageId,
          role: spec.role,
          decision: "approve",
          by,
          at: at.toISOString(),
          signed: signature
            ? { verified: true, manifest_hash: signature.manifestHash, credential: signature.credential }
            : null,
          evidence,
        },
      });
      policy = await decideAndRecord(tx, c.policy, {
        workspaceId,
        releaseId,
        stageId: d.stageId,
        actor: { type: actor.type, id: actor.id, name: actor.name },
        input,
      });
      if (!policy.allow) return { ok: false as const, denied: policy };
    }
    const [a] = await tx
      .insert(approvals)
      .values({
        workspaceId,
        releaseId,
        stageId: d.stageId,
        decision: d.decision,
        actorId: actor.id,
        actorName: actor.name,
        role: actor.role ?? spec.role,
        via: d.via,
        manifestHash: d.manifestHash,
        comment: d.comment?.trim() || null,
        evidence,
        assertion: signature ? storedSignature(signature) : null,
        createdAt: at,
      })
      .returning({ id: approvals.id });
    if (!a) throw new Error("approval insert returned nothing");
    return { ok: true as const, approvalId: a.id, policy };
  });
  if (!done.ok) refuse(done.denied);
  await c.workflows.signal(runOf(workspaceId, releaseId), "approve", {
    stageId: d.stageId,
    approvalId: done.approvalId,
    decision: d.decision,
    actor: actor.id,
    manifestHash: d.manifestHash,
  });
  return {
    approvalId: done.approvalId,
    ...(done.policy ? { policy: { decision: done.policy.id, warn: done.policy.warn } } : {}),
  };
}

/** The browser's passkey ceremony for an approval: the approver's passkeys, the manifest as challenge. */
export async function approvalOptions(
  c: ReleaseContext,
  workspaceId: string,
  actor: Actor,
  releaseId: string,
  stageId: string,
): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; manifestHash: string }> {
  const settings = c.webauthn;
  if (!settings)
    throw new ServiceError(404, "this server doesn't take passkey-signed approvals", "not_found");
  if (actor.type === "token") throw new ServiceError(403, "an API token can't sign an approval", "forbidden");
  return withWorkspace(c.db, workspaceId, async (tx) => {
    const r = await mustLoad(tx, releaseId);
    const [stage] = await tx
      .select({ status: releaseStages.status, kind: releaseStages.kind })
      .from(releaseStages)
      .where(and(eq(releaseStages.releaseId, releaseId), eq(releaseStages.stageId, stageId)));
    if (!stage || (stage.kind !== "approval" && stage.kind !== "post_review"))
      throw new ServiceError(404, `no approval stage ${stageId}`, "not_found");
    if (stage.status !== "waiting")
      throw new ServiceError(
        409,
        `${stageId} isn't waiting for a decision (it is ${stage.status})`,
        "conflict",
      );
    const manifestHash = r.manifestHash ?? "";
    return { options: await signingOptions(tx, settings, actor.id, manifestHash), manifestHash };
  });
}

export type Need = "required" | "recommended" | null;

/**
 * What the release policy asks of each approval stage's approvers: a passkey signature, test
 * evidence. Required when the control denies without it, recommended when it warns.
 */
export async function approvalNeeds(
  c: ReleaseContext,
  workspaceId: string,
  stages: StageSpec[],
): Promise<Record<string, { signature: Need; evidence: Need }>> {
  const engine = c.policy;
  if (!engine) return {};
  let config: Record<string, unknown>;
  try {
    config = (await withWorkspace(c.db, workspaceId, (tx) => engine.load(tx, workspaceId))).policy.config();
  } catch {
    // A pack that doesn't compile denies everything; the stage says why when someone decides.
    return {};
  }
  const modes = (config.controls ?? {}) as Record<string, string>;
  const level = (control: string): Need =>
    (modes[control] ?? "deny") === "deny" ? "required" : modes[control] === "warn" ? "recommended" : null;
  const roles = (section: string) => {
    const v = (config[section] as { roles?: unknown } | undefined)?.roles;
    return Array.isArray(v) ? v.map(String) : [];
  };
  const signers = roles("signatures");
  const testers = roles("evidence");
  const out: Record<string, { signature: Need; evidence: Need }> = {};
  for (const s of stages)
    if (s.kind === "approval" || s.kind === "post_review")
      out[s.id] = {
        signature: signers.includes(s.role) ? level("signatures") : null,
        evidence: testers.includes(s.role) ? level("evidence") : null,
      };
  return out;
}

/** A release manager goes past a block or a window, with a reason that goes into the evidence. */
export async function overrideStage(
  c: ReleaseContext,
  workspaceId: string,
  actor: Actor,
  releaseId: string,
  o: { stageId: string; justification: string },
): Promise<{ overrideId: string }> {
  const justification = o.justification.trim();
  if (justification.length < 10)
    throw new ServiceError(
      400,
      "say why, in at least 10 characters: it goes into the release's evidence",
      "bad_request",
    );
  const done = await withWorkspace(c.db, workspaceId, async (tx) => {
    const r = await mustLoad(tx, releaseId);
    if (TERMINAL.has(r.status) || r.status === "draft")
      throw new ServiceError(409, `the release is ${r.status}`, "conflict");
    const [stage] = await tx
      .select()
      .from(releaseStages)
      .where(and(eq(releaseStages.releaseId, releaseId), eq(releaseStages.stageId, o.stageId)));
    if (!stage) throw new ServiceError(404, `no stage ${o.stageId}`, "not_found");
    const kind =
      stage.status === "blocked"
        ? "block"
        : stage.kind === "window" && stage.status === "waiting"
          ? "window"
          : undefined;
    if (!kind)
      throw new ServiceError(
        409,
        `${o.stageId} is ${stage.status}: only a blocked stage or a release waiting for its window can be overridden`,
        "conflict",
      );
    if (c.policy) {
      const spec = (r.stages as StageSpec[]).find((x) => x.id === o.stageId);
      const system =
        spec && "system" in spec ? spec.system : spec && "target" in spec ? spec.target : undefined;
      const input = await buildInput(tx, {
        workspaceId,
        releaseId,
        idx: c.landscape(),
        now: c.now?.() ?? new Date(),
        point: "override",
        actor: personOf(actor),
        override: { stage: o.stageId, kind, reason: justification },
        system,
      });
      const policy = await decideAndRecord(tx, c.policy, {
        workspaceId,
        releaseId,
        stageId: o.stageId,
        actor: { type: actor.type, id: actor.id, name: actor.name },
        input,
      });
      if (!policy.allow) return { ok: false as const, denied: policy };
    }
    const [row] = await tx
      .insert(overrides)
      .values({
        workspaceId,
        releaseId,
        stageId: o.stageId,
        kind,
        actorId: actor.id,
        actorName: actor.name,
        justification,
      })
      .returning({ id: overrides.id });
    if (!row) throw new Error("override insert returned nothing");
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "release.override",
      subjectType: "release",
      subjectId: releaseId,
      data: { stage: o.stageId, kind, justification },
    });
    return { ok: true as const, overrideId: row.id };
  });
  if (!done.ok) refuse(done.denied);
  await c.workflows.signal(runOf(workspaceId, releaseId), "override", {
    stageId: o.stageId,
    overrideId: done.overrideId,
    actor: actor.id,
  });
  return { overrideId: done.overrideId };
}

export async function delegateApproval(
  c: ReleaseContext,
  workspaceId: string,
  actor: Actor,
  releaseId: string,
  o: { stageId: string; to: string; organizationId: string },
): Promise<void> {
  await withWorkspace(c.db, workspaceId, async (tx) => {
    const r = await mustLoad(tx, releaseId);
    const spec = (r.stages as StageSpec[]).find((s) => s.id === o.stageId);
    const [req] = await tx
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.releaseId, releaseId), eq(approvalRequests.stageId, o.stageId)));
    if (!spec || !req || req.status !== "open")
      throw new ServiceError(409, `${o.stageId} isn't waiting for an approval`, "conflict");
    if (actor.role !== req.role && actor.role !== "admin" && req.delegatedTo !== actor.id)
      throw new ServiceError(
        403,
        `only the ${req.role.replace("_", " ")} role can hand this approval on`,
        "forbidden",
      );
  });
  const [member] = await c.db
    .select({ userId: schema.members.userId })
    .from(schema.members)
    .where(and(eq(schema.members.organizationId, o.organizationId), eq(schema.members.userId, o.to)))
    .limit(1);
  if (!member) throw new ServiceError(404, "that person isn't a member of this organization", "not_found");
  await c.workflows.signal(runOf(workspaceId, releaseId), "delegate", {
    stageId: o.stageId,
    to: o.to,
    actor: actor.id,
  });
}

export async function cancelRelease(
  c: ReleaseContext,
  workspaceId: string,
  actor: Actor,
  releaseId: string,
  reason: string,
): Promise<void> {
  const signal = await withWorkspace(c.db, workspaceId, async (tx) => {
    const r = await mustLoad(tx, releaseId);
    if (TERMINAL.has(r.status)) throw new ServiceError(409, `the release is already ${r.status}`, "conflict");
    const live = await tx
      .select({ id: deployments.id })
      .from(deployments)
      .where(and(eq(deployments.releaseId, releaseId), eq(deployments.status, "deployed")));
    if (live.length)
      throw new ServiceError(409, "the release has deployed already: roll it back instead", "conflict");
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "release.cancel_requested",
      subjectType: "release",
      subjectId: releaseId,
      data: { reason },
    });
    if (r.status === "draft") {
      await tx
        .update(releases)
        .set({ status: "cancelled", finishedAt: new Date(), updatedAt: new Date() })
        .where(eq(releases.id, releaseId));
      return false;
    }
    return true;
  });
  if (signal) await c.workflows.signal(runOf(workspaceId, releaseId), "cancel", { actor: actor.id, reason });
}

/** Rolls back what a release deployed: through its own workflow while it runs, a rollback run after. */
export async function rollbackRelease(
  c: ReleaseContext,
  workspaceId: string,
  actor: Actor,
  releaseId: string,
  reason: string,
): Promise<{ via: "signal" | "workflow" }> {
  if (reason.trim().length < 10)
    throw new ServiceError(
      400,
      "say why, in at least 10 characters: it goes into the release's evidence",
      "bad_request",
    );
  const plan = await withWorkspace(c.db, workspaceId, async (tx) => {
    const r = await mustLoad(tx, releaseId);
    const live = await tx
      .select({ d: deployments, i: releaseItems })
      .from(deployments)
      .innerJoin(releaseItems, eq(releaseItems.id, deployments.itemId))
      .where(and(eq(deployments.releaseId, releaseId), eq(deployments.status, "deployed")))
      .orderBy(asc(deployments.deployedAt), asc(deployments.createdAt));
    if (live.length === 0)
      throw new ServiceError(409, "nothing this release deployed is still in place", "conflict");
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "release.rollback_requested",
      subjectType: "release",
      subjectId: releaseId,
      data: { reason },
    });
    return { running: !TERMINAL.has(r.status), live };
  });
  if (plan.running) {
    await c.workflows.signal(runOf(workspaceId, releaseId), "rollback", { actor: actor.id, reason });
    return { via: "signal" };
  }
  const input: RollbackInput = {
    releaseId,
    reason,
    deployments: plan.live.map(({ d, i }) => ({
      deploymentId: d.id,
      system: d.system,
      item: { id: i.id, kind: i.kind as ItemKind, ref: i.ref, version: i.version ?? undefined },
    })),
  };
  const n = (await c.workflows.start(
    {
      workspaceId,
      id: `rollback:${releaseId}:${plan.live
        .map(({ d }) => d.id)
        .join(",")
        .slice(0, 200)}`,
    },
    "rollback",
    input,
  ))
    ? 1
    : 0;
  if (n === 0) throw new ServiceError(409, "a rollback of these deploys is already running", "conflict");
  return { via: "workflow" };
}

/**
 * The release's evidence (plan P8; P9 adds the PDF and signatures): the manifest and its hash, every
 * approval with who, how and for which manifest, overrides with their reasons, deploys and undos,
 * the messages sent, and a digest of the workflow's history.
 */
export async function releaseEvidence(c: ReleaseContext, workspaceId: string, releaseId: string) {
  const detail = await getRelease(c.db, workspaceId, releaseId);
  const manifest = await withWorkspace(
    c.db,
    workspaceId,
    async (tx) => (await mustLoad(tx, releaseId)).manifest,
  );
  const history = (await c.workflows.history?.(runOf(workspaceId, releaseId))) ?? [];
  return {
    kind: "triage.release-evidence/v1" as const,
    generatedAt: (c.now?.() ?? new Date()).toISOString(),
    release: {
      id: detail.id,
      name: detail.name,
      kind: detail.kind,
      status: detail.status,
      route: detail.route,
      createdBy: detail.createdBy,
      createdAt: detail.createdAt,
      finishedAt: detail.finishedAt,
    },
    manifest,
    manifestHash: detail.manifestHash,
    items: detail.items,
    stages: detail.stages.map((s) => ({
      id: s.id,
      kind: s.kind,
      status: s.status,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      detail: s.detail,
    })),
    approvals: detail.approvals,
    overrides: detail.overrides,
    deployments: detail.deployments,
    rollbacks: detail.rollbacks,
    notifications: detail.notifications,
    workflow: {
      run: runOf(workspaceId, releaseId).id,
      events: history.length,
      digest: createHash("sha256").update(canonical(history)).digest("hex"),
    },
  };
}

export interface LinkView {
  claims: LinkClaims;
  release: ReleaseDetail;
  stage: ReleaseDetail["stages"][number];
}

/** What a signed approval link points at, if it is valid and still current. */
export async function readApprovalLink(
  db: Db,
  key: Buffer,
  token: string,
  workspaceId: string,
  now: number,
): Promise<LinkView> {
  const check = readLink(key, token, now);
  if (!check.ok)
    throw new ServiceError(
      check.reason === "expired" ? 410 : 400,
      check.reason === "expired" ? "this approval link has expired" : "this isn't a valid approval link",
      check.reason === "expired" ? "expired" : "bad_request",
    );
  if (check.claims.w !== workspaceId)
    throw new ServiceError(403, "this link belongs to another workspace: switch to it first", "forbidden");
  const release = await getRelease(db, workspaceId, check.claims.r);
  const stage = release.stages.find((s) => s.id === check.claims.s);
  if (!stage) throw new ServiceError(404, "the stage this link names is gone", "not_found");
  return { claims: check.claims, release, stage };
}

/** Tells every release still running that the change calendar changed: one waiting for its window looks again. */
export async function calendarChanged(c: ReleaseContext, workspaceId: string): Promise<number> {
  const live = await withWorkspace(c.db, workspaceId, (tx) =>
    tx
      .select({ id: releases.id })
      .from(releases)
      .where(inArray(releases.status, ["running", "waiting", "blocked"])),
  );
  let told = 0;
  for (const r of live) {
    try {
      await c.workflows.signal(runOf(workspaceId, r.id), "calendar", {
        at: (c.now?.() ?? new Date()).toISOString(),
      });
      told++;
    } catch {
      // Finished meanwhile: nothing to tell.
    }
  }
  return told;
}
