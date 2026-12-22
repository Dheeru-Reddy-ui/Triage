/**
 * The release workflow's activities (plan P8): every side effect the workflow has, against the
 * database, the landscape and the people involved. Each runs in the run's workspace, under RLS, at
 * the engine's time, so a test that skips the clock sees the same timestamps a real night would.
 */
import { review } from "@triage/ai";
import {
  changeOfArtifact,
  type LandscapeIndex,
  planImportsAsync,
  reviewIntegration,
  simulateImportsAsync,
} from "@triage/core";
import { appendAudit, type Db, schema, type Tx, withWorkspace } from "@triage/db";
import type { ActivityFn, ActivityInfo } from "@triage/workflows/engine";
import {
  type ApprovalRequest,
  type DeployInput,
  type EscalateInput,
  ITEM_KINDS,
  type PlanResult,
  type PolicyStageInput,
  type PolicyStageResult,
  type ReleaseItem,
  type ReviewInput,
  type ReviewResult,
  type SimulateResult,
  type StageSpec,
  type UndeployInput,
  type UpdateInput,
  type ValidateResult,
  type VerifyInput,
  windowAt,
} from "@triage/workflows/release";
import { and, asc, eq } from "drizzle-orm";
import { type EventBus, event } from "../bus";
import type { CleanCore } from "../cleancore/index";
import { readParameterValues, withParameters } from "../integration/index";
import { createPolicyEngine, decideAndRecord, type PolicyEngine } from "../policy/engine";
import { buildInput } from "../policy/input";
import { latestReviews, saveReview } from "../reviews";
import { calendarOf } from "./calendar";
import { signLink } from "./links";
import { type Manifest, manifestHash, manifestOf } from "./manifest";
import type { ApprovalAsk } from "./messages";
import { type Delivery, notify } from "./notify";
import {
  artifactOf,
  deployArtifact,
  deployedTransports,
  deployedUnder,
  deployTransport,
  simulateTransport,
  type TransportImport,
  undeploy,
  verify,
} from "./targets";

const { releases, releaseItems, releaseStages, approvalRequests, approvals } = schema;

/** Plans and simulations run in the background at half the process's time (see `runStepsAsync`). */
const BACKGROUND = { duty: 0.5 };

export interface ReleaseActivityDeps {
  db: Db;
  landscape: () => LandscapeIndex;
  /** Loads what reviewing or simulating against a system reads (real code comes from git). */
  prepare?: ((system: string) => Promise<void>) | undefined;
  bus?: EventBus | undefined;
  delivery?: Delivery | undefined;
  /** Signed approval links: their key and the web app's address. */
  links: { key: Buffer; webUrl: string };
  /** The release policy (P9); the built-in pack with each workspace's versions when not given. */
  policy?: PolicyEngine | undefined;
  /** Clean-core levels for the policy's clean_core control (P10), when the catalog is loaded. */
  cleanCore?: CleanCore | undefined;
  /** Tests only: run around a deploy's effect. The crash test stops the worker in them. */
  hooks?: {
    beforeDeploy?: ((key: string) => Promise<void>) | undefined;
    /** Inside the deploy's transaction, after its effect, before the commit. */
    inDeploy?: ((key: string) => Promise<void>) | undefined;
    afterDeploy?: ((key: string) => Promise<void>) | undefined;
  };
}

const TERMINAL_STAGE = new Set([
  "passed",
  "overridden",
  "failed",
  "skipped",
  "rejected",
  "rolled_back",
  "cancelled",
]);
const TERMINAL_RELEASE = new Set(["done", "rejected", "rolled_back", "rollback_failed", "cancelled"]);

const KIND_NAMES: Record<string, [string, string]> = {
  transport: ["transport", "transports"],
  cpi_package: ["CPI package", "CPI packages"],
  mta_archive: ["MTA archive", "MTA archives"],
};

export function itemsSummary(items: Array<{ kind: string }>): string {
  return ITEM_KINDS.map((k) => {
    const n = items.filter((i) => i.kind === k).length;
    const [one, many] = KIND_NAMES[k] ?? [k, `${k}s`];
    return n ? `${n} ${n === 1 ? one : many}` : "";
  })
    .filter(Boolean)
    .join(", ");
}

export function stageTitle(s: StageSpec): string {
  switch (s.kind) {
    case "validate":
      return "Checks";
    case "review":
      return `Review against ${s.target}`;
    case "plan":
      return `Import plan for ${s.target}`;
    case "simulate":
      return `Simulation in ${s.system}`;
    case "approval":
      return s.role === "qa"
        ? "QA sign-off"
        : s.role === "cab"
          ? "CAB approval"
          : `${s.role.replace("_", " ")} approval`;
    case "policy":
      return `Release policy for ${s.system}`;
    case "window":
      return `Change window in ${s.system}`;
    case "deploy":
      return `Deploy to ${s.system}`;
    case "verify":
      return `Checks in ${s.system}`;
    case "post_review":
      return "Review after the urgent fix";
  }
}

interface Loaded {
  release: typeof releases.$inferSelect;
  items: Array<ReleaseItem & { rowId: string; title: string | null }>;
}

async function load(tx: Tx, releaseId: string): Promise<Loaded> {
  const [release] = await tx.select().from(releases).where(eq(releases.id, releaseId)).limit(1);
  if (!release) throw new Error(`no release ${releaseId}`);
  const rows = await tx
    .select()
    .from(releaseItems)
    .where(eq(releaseItems.releaseId, releaseId))
    .orderBy(asc(releaseItems.position));
  return {
    release,
    items: rows.map((r) => ({
      id: r.id,
      rowId: r.id,
      kind: r.kind as ReleaseItem["kind"],
      ref: r.ref,
      version: r.version ?? undefined,
      title: r.title,
    })),
  };
}

export function releaseActivities(d: ReleaseActivityDeps): Record<string, ActivityFn> {
  const ws = (info: ActivityInfo) => info.workspaceId;
  const inWs = <T>(info: ActivityInfo, fn: (tx: Tx) => Promise<T>) => withWorkspace(d.db, ws(info), fn);
  const publish = (workspaceId: string, data: Record<string, string | number | boolean | null>) =>
    d.bus?.publish(event("release.updated", workspaceId, data)).catch(() => {});

  /**
   * An iFlow package or MTA in a release (revision 2, P11): the integration review of the change that
   * ships it, with the workspace's parameter values. An artifact the landscape doesn't model passes
   * with a note: its deploy and health checks still run.
   */
  const reviewArtifact = async (i: ReviewInput, info: ActivityInfo): Promise<ReviewResult> => {
    const idx = d.landscape();
    const kind = i.kind === "mta_archive" ? "mta_archive" : "cpi_package";
    const change = changeOfArtifact(idx.landscape, { kind, ref: i.transport, version: i.version });
    if (!change)
      return {
        itemId: i.itemId,
        transport: i.transport,
        decision: "PASS",
        findings: 0,
        note: `${i.transport} ${i.version ?? ""} has no model in the landscape: only its deploy and health checks run`,
      };
    const values = await inWs(info, (tx) => readParameterValues(tx, ws(info)));
    const request = { change: change.id, target: i.target };
    const gate = reviewIntegration(withParameters(idx.landscape, values), request);
    const outcome = await review({
      landscape: idx,
      request,
      gate,
      offlineReason: "a release reviews its changes with the gate",
    });
    const id = await saveReview(d.db, ws(info), outcome, {
      via: "release",
      actorType: "system",
      actorId: null,
      actorName: "release workflow",
      keySource: "none",
      mode: "trusted",
      at: new Date(info.now),
    });
    return {
      itemId: i.itemId,
      transport: i.transport,
      decision: gate.decision,
      reviewId: id,
      findings: gate.findings.filter((f) => f.severity !== "INFO").length,
      blockers: gate.findings
        .filter((f) => f.severity === "BLOCK")
        .map((f) => `${f.rule ?? f.check}: ${f.message}`),
      note: change.id === i.transport ? undefined : `reviewed as change ${change.id}`,
    };
  };

  /** Asks `recipient` on every channel, with a signed link that lasts a day past the deadline. */
  const ask = async (
    info: ActivityInfo,
    releaseId: string,
    stageId: string,
    role: string,
    dueAt: number,
    recipient: string,
    note?: string,
  ) => {
    const { release, items } = await inWs(info, (tx) => load(tx, releaseId));
    const stages = release.stages as StageSpec[];
    const spec = stages.find((s) => s.id === stageId);
    const hash = release.manifestHash ?? "";
    const token = signLink(d.links.key, {
      w: ws(info),
      r: releaseId,
      s: stageId,
      h: hash,
      e: Math.floor(dueAt / 1000) + 86_400,
    });
    const a: ApprovalAsk = {
      workspaceId: ws(info),
      releaseId,
      releaseName: release.name,
      urgent: release.kind === "urgent",
      stageId,
      stageTitle: spec ? stageTitle(spec) : stageId,
      role,
      dueAt,
      manifestHash: hash,
      summary: itemsSummary(items),
      releaseUrl: `${d.links.webUrl}/app/releases/${releaseId}`,
      approveUrl: `${d.links.webUrl}/approve/${token}`,
      note,
    };
    return notify(d.db, d.delivery ?? {}, a, recipient, `${a.stageTitle}: ${release.name}`);
  };

  const deploy = async (i: DeployInput, info: ActivityInfo) => {
    await d.prepare?.(i.system);
    await d.hooks?.beforeDeploy?.(info.key);
    // A transport's import is simulated before the transaction that records it, which then checks
    // that nothing was deployed meanwhile.
    let simulated: TransportImport | undefined;
    if (i.item.kind === "transport") {
      const before = await inWs(info, async (tx) =>
        (await deployedUnder({ tx, workspaceId: ws(info), key: info.key }))
          ? undefined
          : deployedTransports(tx, ws(info), i.system),
      );
      if (before) simulated = await simulateTransport(d.landscape(), i.item.ref, i.system, before);
    }
    const r = await inWs(info, async (tx) => {
      const { items } = await load(tx, i.releaseId);
      const item = items.find((x) => x.id === i.item.id);
      if (!item) throw new Error(`release ${i.releaseId} has no item ${i.item.id}`);
      const c = {
        tx,
        workspaceId: ws(info),
        releaseId: i.releaseId,
        item,
        system: i.system,
        key: info.key,
        at: info.now,
        landscape: d.landscape(),
      };
      // Deployed under this key already: an attempt whose worker stopped after the commit.
      const prior = await deployedUnder(c);
      if (prior) return prior;
      const res = item.kind === "transport" ? await deployTransport(c, simulated) : await deployArtifact(c);
      await appendAudit(tx, ws(info), {
        actorType: "system",
        actorName: "release workflow",
        action: res.ok ? "release.deployed" : "release.deploy_failed",
        subjectType: "release",
        subjectId: i.releaseId,
        data: {
          item: item.ref,
          kind: item.kind,
          version: item.version ?? null,
          system: i.system,
          rc: res.rc,
          key: info.key,
        },
        at: new Date(info.now),
      });
      await d.hooks?.inDeploy?.(info.key);
      return res;
    });
    // The effect is committed; the workflow hasn't heard of it yet.
    await d.hooks?.afterDeploy?.(info.key);
    return r;
  };

  const undo = async (i: UndeployInput, info: ActivityInfo) =>
    inWs(info, async (tx) => {
      const r = await undeploy({
        tx,
        workspaceId: ws(info),
        releaseId: i.releaseId,
        deploymentId: i.deploymentId,
        key: info.key,
        at: info.now,
      });
      if (r.again) return { ok: r.ok, restored: r.restored };
      await appendAudit(tx, ws(info), {
        actorType: "system",
        actorName: "release workflow",
        action: "release.rolled_back",
        subjectType: "release",
        subjectId: i.releaseId,
        data: { item: i.item.ref, system: i.system, deployment: i.deploymentId, key: info.key },
        at: new Date(info.now),
      });
      return { ok: r.ok, restored: r.restored };
    });

  const activities: Record<string, ActivityFn> = {
    "release.update": async (i: UpdateInput, info) => {
      const at = new Date(info.now);
      await inWs(info, async (tx) => {
        if (i.stage) {
          const [cur] = await tx
            .select({ startedAt: releaseStages.startedAt })
            .from(releaseStages)
            .where(and(eq(releaseStages.releaseId, i.releaseId), eq(releaseStages.stageId, i.stage.id)));
          await tx
            .update(releaseStages)
            .set({
              status: i.stage.status,
              detail: i.stage.detail ?? null,
              startedAt: cur?.startedAt ?? at,
              endedAt: TERMINAL_STAGE.has(i.stage.status) ? at : null,
              updatedAt: at,
            })
            .where(and(eq(releaseStages.releaseId, i.releaseId), eq(releaseStages.stageId, i.stage.id)));
        }
        if (i.status) {
          await tx
            .update(releases)
            .set({ status: i.status, updatedAt: at, finishedAt: TERMINAL_RELEASE.has(i.status) ? at : null })
            .where(eq(releases.id, i.releaseId));
          if (TERMINAL_RELEASE.has(i.status))
            await appendAudit(tx, ws(info), {
              actorType: "system",
              actorName: "release workflow",
              action: `release.${i.status}`,
              subjectType: "release",
              subjectId: i.releaseId,
              at,
            });
        }
      });
      await publish(ws(info), {
        id: i.releaseId,
        stage: i.stage?.id ?? null,
        status: i.stage?.status ?? i.status ?? null,
      });
      return null;
    },

    "release.validate": async (i: { releaseId: string }, info): Promise<ValidateResult> => {
      const { release, items } = await inWs(info, (tx) => load(tx, i.releaseId));
      const idx = d.landscape();
      const problems: string[] = [];
      if (items.length === 0) problems.push("the release ships nothing");
      for (const it of items) {
        if (it.kind === "transport" && !idx.transports.has(it.ref))
          problems.push(`${it.ref} is not a transport in this landscape`);
        if (it.kind !== "transport") {
          const a = artifactOf(it.kind, it.ref);
          if (!a) problems.push(`${it.ref} is not a known ${KIND_NAMES[it.kind]?.[0] ?? it.kind}`);
          else if (!a.versions.some((v) => v.version === it.version))
            problems.push(`${it.ref} has no version ${it.version ?? "(none given)"}`);
        }
      }
      const route = release.route as { test: string; production: string };
      const now = manifestHash(
        manifestOf({
          tests: (release.manifest as Manifest | null)?.tests,
          id: release.id,
          name: release.name,
          kind: release.kind as "normal" | "urgent",
          route,
          items,
          stages: release.stages as StageSpec[],
        }),
      );
      if (now !== release.manifestHash)
        problems.push("the release changed after it was submitted: its manifest no longer matches");
      return { ok: problems.length === 0, problems };
    },

    "release.review": async (i: ReviewInput, info): Promise<ReviewResult> => {
      if (i.kind === "cpi_package" || i.kind === "mta_archive") return reviewArtifact(i, info);
      const { items } = await inWs(info, (tx) => load(tx, i.releaseId));
      const refs = items.filter((x) => x.kind === "transport").map((x) => x.ref);
      await d.prepare?.(i.target);
      const idx = d.landscape();
      // The release's own transports the planner imports before this one: the change is reviewed
      // with them in place, not against production as it is today.
      const order = (await planImportsAsync(idx, { target: i.target, bundle: refs }, BACKGROUND)).order;
      const after = order
        .slice(0, Math.max(0, order.indexOf(i.transport)))
        .filter((t) => refs.includes(t) && !idx.isImported(t, i.target));
      if (after.length) {
        // On top of what this workspace already deployed there, then the release's earlier transports.
        const deployed = await inWs(info, (tx) => deployedTransports(tx, ws(info), i.target));
        const sim = await simulateImportsAsync(
          idx.landscape,
          {
            steps: [[i.transport]],
            systems: [i.target],
            applied: { [i.target]: [...deployed, ...after] },
          },
          BACKGROUND,
        );
        const mine = sim.systems[0]?.imports.at(-1);
        const decision =
          mine?.status === "failed" ? "BLOCK" : ((mine?.decision ?? "PASS") as ReviewResult["decision"]);
        return {
          itemId: i.itemId,
          transport: i.transport,
          decision,
          findings: (mine?.blockers.length ?? 0) + (mine?.warnings ?? 0),
          after,
          blockers: mine?.blockers.map((b) => `${b.check}: ${b.message}`),
        };
      }
      const latest = (await latestReviews(d.db, ws(info), i.target)).find((r) => r.change === i.transport);
      if (latest)
        return {
          itemId: i.itemId,
          transport: i.transport,
          decision: latest.decision as ReviewResult["decision"],
          reviewId: latest.id,
          findings: 0,
        };
      // Not reviewed yet: the deterministic gate decides, as it does when no model is available.
      const outcome = await review({
        landscape: idx,
        request: { change: i.transport, target: i.target },
        offlineReason: "a release reviews its changes with the gate",
      });
      const id = await saveReview(d.db, ws(info), outcome, {
        via: "release",
        actorType: "system",
        actorId: null,
        actorName: "release workflow",
        keySource: "none",
        mode: "trusted",
        at: new Date(info.now),
      });
      const blockers = outcome.gate.findings.filter((f) => f.severity === "BLOCK");
      return {
        itemId: i.itemId,
        transport: i.transport,
        decision: outcome.decision,
        reviewId: id,
        findings: outcome.gate.findings.filter((f) => f.severity !== "INFO").length,
        blockers: blockers.map((b) => `${b.check}: ${b.message}`),
      };
    },

    "release.plan": async (i: { releaseId: string; target: string }, info): Promise<PlanResult> => {
      const { items } = await inWs(info, (tx) => load(tx, i.releaseId));
      const transports = items.filter((x) => x.kind === "transport");
      const byRef = new Map(transports.map((t) => [t.ref, t.id]));
      const problems: string[] = [];
      let order: string[] = [];
      if (transports.length) {
        await d.prepare?.(i.target);
        const plan = await planImportsAsync(
          d.landscape(),
          { target: i.target, bundle: transports.map((t) => t.ref) },
          BACKGROUND,
        );
        for (const b of plan.blockers) problems.push(`${b.transport}: ${b.detail}`);
        for (const a of plan.added)
          if (!byRef.has(a.transport))
            problems.push(`${a.transport} has to ship too: ${a.requiredBy} needs ${a.detail}`);
        order = plan.order.flatMap((ref) => (byRef.has(ref) ? [byRef.get(ref) as string] : []));
        // Already in the target: still deployed (and recorded as such), first.
        for (const t of transports) if (!order.includes(t.id)) order.unshift(t.id);
      }
      for (const k of ["cpi_package", "mta_archive"] as const)
        for (const x of items) if (x.kind === k) order.push(x.id);
      return { ok: problems.length === 0, order, problems };
    },

    "release.simulate": async (
      i: { releaseId: string; system: string; order: string[] },
      info,
    ): Promise<SimulateResult> => {
      const { items } = await inWs(info, (tx) => load(tx, i.releaseId));
      const byId = new Map(items.map((x) => [x.id, x]));
      const refs = i.order.flatMap((id) => {
        const it = byId.get(id);
        return it?.kind === "transport" ? [it.ref] : [];
      });
      const problems: string[] = [];
      let maxRc = 0;
      if (refs.length) {
        await d.prepare?.(i.system);
        const before = await inWs(info, (tx) => deployedTransports(tx, ws(info), i.system));
        const sim = await simulateImportsAsync(
          d.landscape().landscape,
          {
            steps: refs.map((r) => [r]),
            systems: [i.system],
            applied: { [i.system]: before },
          },
          BACKGROUND,
        );
        const mine = (sim.systems[0]?.imports ?? [])
          .filter((x) => refs.includes(x.transport))
          .slice(-refs.length);
        for (const x of mine) {
          maxRc = Math.max(maxRc, x.rc ?? 0);
          if (x.status === "failed" || (x.rc ?? 0) >= 8)
            problems.push(
              `${x.transport} would import with RC ${x.rc ?? 12}${x.blockers[0] ? `: ${x.blockers[0].message}` : ""}`,
            );
        }
      }
      for (const it of items) {
        if (it.kind === "transport") continue;
        const v = artifactOf(it.kind, it.ref)?.versions.find((x) => x.version === it.version);
        if (v?.deploys === false) {
          maxRc = Math.max(maxRc, 8);
          problems.push(`${it.ref} ${it.version}: ${v.note ?? "would fail to deploy"}`);
        }
      }
      return { ok: problems.length === 0, maxRc, problems };
    },

    "release.requestApproval": async (i: ApprovalRequest, info) => {
      const at = new Date(info.now);
      await inWs(info, (tx) =>
        tx
          .insert(approvalRequests)
          .values({
            workspaceId: ws(info),
            releaseId: i.releaseId,
            stageId: i.stageId,
            role: i.role,
            dueAt: new Date(i.dueAt),
            afterDeploy: i.afterDeploy ?? false,
            status: "open",
            createdAt: at,
            updatedAt: at,
          })
          .onConflictDoUpdate({
            target: [approvalRequests.releaseId, approvalRequests.stageId],
            set: { role: i.role, dueAt: new Date(i.dueAt), status: "open", updatedAt: at },
          }),
      );
      const sent = await ask(info, i.releaseId, i.stageId, i.role, i.dueAt, `role:${i.role}`);
      return { asked: sent.map((s) => `${s.channel}:${s.status}`) };
    },

    "release.acceptApproval": async (i: { releaseId: string; stageId: string; approvalId: string }, info) => {
      await inWs(info, async (tx) => {
        const [a] = await tx
          .update(approvals)
          .set({ counted: true })
          .where(eq(approvals.id, i.approvalId))
          .returning();
        await tx
          .update(approvalRequests)
          .set({ status: "decided", updatedAt: new Date(info.now) })
          .where(and(eq(approvalRequests.releaseId, i.releaseId), eq(approvalRequests.stageId, i.stageId)));
        if (a)
          await appendAudit(tx, ws(info), {
            actorType: "user",
            actorId: a.actorId,
            actorName: a.actorName,
            action: a.decision === "approve" ? "release.approved" : "release.rejected",
            subjectType: "release",
            subjectId: i.releaseId,
            data: { stage: i.stageId, role: a.role, via: a.via, manifestHash: a.manifestHash },
            at: new Date(info.now),
          });
      });
      return null;
    },

    "release.escalate": async (i: EscalateInput, info) => {
      const [req] = await inWs(info, (tx) =>
        tx
          .update(approvalRequests)
          .set({ escalations: i.level, escalatedTo: i.escalateTo, updatedAt: new Date(info.now) })
          .where(and(eq(approvalRequests.releaseId, i.releaseId), eq(approvalRequests.stageId, i.stageId)))
          .returning(),
      );
      const late = req ? Math.round((info.now - req.createdAt.getTime()) / 3_600_000) : 0;
      await ask(
        info,
        i.releaseId,
        i.stageId,
        req?.role ?? i.escalateTo,
        info.now,
        `role:${i.escalateTo}`,
        `Escalated: no decision from the ${req?.role ?? "approver"} role after ${late} hours.`,
      );
      return null;
    },

    "release.delegate": async (
      i: { releaseId: string; stageId: string; to: string; actor: string },
      info,
    ) => {
      const [req] = await inWs(info, (tx) =>
        tx
          .update(approvalRequests)
          .set({ delegatedTo: i.to, delegatedBy: i.actor, updatedAt: new Date(info.now) })
          .where(and(eq(approvalRequests.releaseId, i.releaseId), eq(approvalRequests.stageId, i.stageId)))
          .returning(),
      );
      await ask(
        info,
        i.releaseId,
        i.stageId,
        req?.role ?? "",
        req?.dueAt.getTime() ?? info.now,
        `user:${i.to}`,
        "Delegated to you.",
      );
      return null;
    },

    // The release policy before production (P9): the deploy point, with the release's creator as the
    // one who deploys it. The decision is recorded and audited; a denial blocks the stage.
    "release.policy": async (i: PolicyStageInput, info): Promise<PolicyStageResult> => {
      const idx = d.landscape();
      d.policy ??= createPolicyEngine();
      const engine = d.policy;
      // The clean_core control reads the levels of the code as it ships, so that code is loaded first.
      const cc = d.cleanCore;
      if (cc) await d.prepare?.(i.system);
      return inWs(info, async (tx) => {
        const input = await buildInput(tx, {
          workspaceId: ws(info),
          releaseId: i.releaseId,
          idx,
          now: new Date(info.now),
          point: "deploy",
          system: i.system,
          ...(cc ? { cleanCore: (ref: string, system: string) => cc.policyLevels(idx, ref, system) } : {}),
        });
        const r = await decideAndRecord(tx, engine, {
          workspaceId: ws(info),
          releaseId: i.releaseId,
          stageId: i.stageId,
          actor: { type: "system", id: "release-workflow", name: "Release workflow" },
          input,
        });
        const view = (f: (typeof r.deny)[number]) => ({
          control: f.control,
          rule: f.rule,
          message: f.message,
          ...(f.subject !== undefined ? { subject: f.subject } : {}),
        });
        return { allow: r.allow, deny: r.deny.map(view), warn: r.warn.map(view), decisionId: r.id };
      });
    },

    "release.window": async (i: { system: string }, info) => {
      const cal = await inWs(info, (tx) => calendarOf(tx, ws(info), info.now));
      return windowAt(cal, i.system, info.now);
    },

    "release.verify": async (i: VerifyInput, info) =>
      inWs(info, (tx) => verify({ tx, workspaceId: ws(info), deploymentIds: i.deploymentIds })),
  };
  for (const k of ITEM_KINDS) {
    activities[`deploy.${k}`] = deploy;
    activities[`undeploy.${k}`] = undo;
  }
  return activities;
}
