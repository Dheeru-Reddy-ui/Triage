/**
 * ReleaseWorkflow (plan P8). Deterministic: everything it learns comes from activities and signals,
 * all time from the context. It runs the configured stages in order:
 *
 * - checks, a review of every transport (one child workflow each) and the import plan; a BLOCK holds
 *   the release until a release manager overrides it with a justification, or someone cancels;
 * - simulations, deploys (one activity per item, each under its own idempotency key) and post-deploy
 *   checks; a failed deploy or check undoes the deploys before it, newest first (the rollback saga);
 * - approvals as signals, with an SLA timer that escalates and delegation while waiting;
 * - the change window, re-checked when it opens in case a freeze was booked meanwhile;
 * - for an urgent fix, the review that has to follow within 24 hours, escalated when it is late.
 */
import { ActivityFailure, type WorkflowContext } from "../context";
import {
  ACTIVITIES,
  type ApprovalRequest,
  type ApprovalSignal,
  type CancelSignal,
  type DelegateSignal,
  type DeployResult,
  type OverrideSignal,
  type PlanResult,
  type PolicyStageResult,
  type ReleaseInput,
  type ReleaseItem,
  type ReleaseOutcome,
  type ReleaseStatus,
  type ReviewInput,
  type ReviewResult,
  type RollbackSignal,
  SIGNALS,
  type SimulateResult,
  type StageSpec,
  type StageStatus,
  type ValidateResult,
  type VerifyResult,
  type WindowResult,
} from "./types";

const HOUR = 3_600_000;

interface Deployed {
  item: ReleaseItem;
  system: string;
  deploymentId: string;
  key: string;
}

type Stop = Exclude<ReleaseStatus, "running" | "waiting" | "blocked" | "deployed">;

export async function releaseWorkflow(ctx: WorkflowContext, input: ReleaseInput): Promise<ReleaseOutcome> {
  const approvals: ApprovalSignal[] = [];
  const overrides = new Map<string, OverrideSignal>();
  const delegations: DelegateSignal[] = [];
  let cancel: CancelSignal | undefined;
  let rollback: RollbackSignal | undefined;
  ctx.onSignal<ApprovalSignal>(SIGNALS.approve, (s) => approvals.push(s));
  ctx.onSignal<OverrideSignal>(SIGNALS.override, (s) => overrides.set(s.stageId, s));
  ctx.onSignal<DelegateSignal>(SIGNALS.delegate, (s) => delegations.push(s));
  ctx.onSignal<CancelSignal>(SIGNALS.cancel, (s) => {
    cancel ??= s;
  });
  ctx.onSignal<RollbackSignal>(SIGNALS.rollback, (s) => {
    rollback ??= s;
  });
  let calendarChanges = 0;
  ctx.onSignal(SIGNALS.calendar, () => {
    calendarChanges++;
  });

  const releaseId = input.releaseId;
  const items = new Map(input.items.map((i) => [i.id, i]));
  let order = input.items.map((i) => i.id);
  const deployed: Deployed[] = [];
  const rolledBack: string[] = [];

  const update = (
    stage: StageSpec | undefined,
    status: StageStatus | undefined,
    detail?: Record<string, unknown>,
    release?: ReleaseStatus,
  ) =>
    ctx.activity(ACTIVITIES.update, {
      releaseId,
      stage: stage && status ? { id: stage.id, status, detail } : undefined,
      status: release,
    });
  const finish = async (status: ReleaseStatus): Promise<ReleaseOutcome> => {
    await update(undefined, undefined, undefined, status);
    return { status, deployed: deployed.map((d) => d.deploymentId), rolledBack };
  };

  /** The first approval for the stage that was given for this manifest. */
  const decisionFor = (stageId: string) =>
    approvals.find((a) => a.stageId === stageId && a.manifestHash === input.manifestHash);

  /** Undoes deploys newest first; false if one couldn't be undone. */
  const undo = async (list: Deployed[]): Promise<boolean> => {
    let ok = true;
    for (const d of [...list].reverse()) {
      try {
        await ctx.activity(
          ACTIVITIES.undeploy(d.item.kind),
          { releaseId, item: d.item, system: d.system, deploymentId: d.deploymentId },
          { key: `${d.key}:undo`, maxAttempts: 10, backoffMs: 5_000 },
        );
        rolledBack.push(d.deploymentId);
        deployed.splice(deployed.indexOf(d), 1);
      } catch (e) {
        if (!(e instanceof ActivityFailure)) throw e;
        ok = false;
      }
    }
    return ok;
  };

  const rollBack = async (
    stage: StageSpec,
    list: Deployed[],
    why: Record<string, unknown>,
  ): Promise<ReleaseOutcome> => {
    await update(stage, "failed", why);
    const ok = await undo(list);
    await update(stage, ok ? "rolled_back" : "failed", { ...why, undone: rolledBack.length, complete: ok });
    return finish(ok ? "rolled_back" : "rollback_failed");
  };

  /** A blocked stage waits for an override or a cancel. */
  const blocked = async (stage: StageSpec, detail: Record<string, unknown>): Promise<Stop | undefined> => {
    await update(stage, "blocked", detail, "blocked");
    await ctx.waitUntil(() => overrides.has(stage.id) || cancel !== undefined);
    if (cancel) return "cancelled";
    await update(
      stage,
      "overridden",
      { ...detail, override: overrides.get(stage.id)?.overrideId },
      "running",
    );
    return undefined;
  };

  /** Waits for a decision on an approval stage, escalating each time the SLA passes. */
  const approval = async (
    stage: Extract<StageSpec, { kind: "approval" | "post_review" }>,
  ): Promise<"approve" | "reject" | Stop> => {
    const period = (stage.kind === "approval" ? stage.slaHours : stage.withinHours) * HOUR;
    let dueAt = ctx.now() + period;
    const request: ApprovalRequest = {
      releaseId,
      stageId: stage.id,
      role: stage.role,
      dueAt,
      afterDeploy: stage.kind === "post_review" || undefined,
    };
    // Once deployed, a release can't be cancelled, only rolled back; before, it waits for people.
    const cancellable = stage.kind === "approval";
    const waiting = cancellable ? "waiting" : undefined;
    await ctx.activity(ACTIVITIES.requestApproval, request);
    await update(stage, "waiting", { role: stage.role, dueAt }, waiting);
    let level = 0;
    for (;;) {
      const met = await ctx.waitUntil(
        () =>
          decisionFor(stage.id) !== undefined ||
          delegations.length > 0 ||
          (cancellable && cancel !== undefined) ||
          (rollback !== undefined && deployed.length > 0),
        dueAt,
      );
      if (cancellable && cancel) return "cancelled";
      if (rollback && deployed.length) return "rolled_back";
      for (let d = delegations.shift(); d; d = delegations.shift())
        if (d.stageId === stage.id) await ctx.activity(ACTIVITIES.delegate, { releaseId, ...d });
      const decision = decisionFor(stage.id);
      if (decision) {
        await ctx.activity(ACTIVITIES.acceptApproval, {
          releaseId,
          stageId: stage.id,
          approvalId: decision.approvalId,
        });
        return decision.decision;
      }
      if (!met) {
        level++;
        await ctx.activity(ACTIVITIES.escalate, {
          releaseId,
          stageId: stage.id,
          escalateTo: stage.escalateTo,
          level,
        });
        dueAt = ctx.now() + period;
        await update(
          stage,
          "waiting",
          { role: stage.role, dueAt, escalated: level, escalatedTo: stage.escalateTo },
          waiting,
        );
      }
    }
  };

  await update(undefined, undefined, undefined, "running");
  for (const stage of input.stages) {
    if (cancel) return finish("cancelled");
    await update(stage, "running");
    switch (stage.kind) {
      case "validate": {
        const r = await ctx.activity<ValidateResult>(ACTIVITIES.validate, { releaseId });
        if (!r.ok) {
          const stop = await blocked(stage, { problems: r.problems });
          if (stop) return finish(stop);
        } else await update(stage, "passed");
        break;
      }
      case "review": {
        // Revision 2 (P11) reviews iFlow packages and MTAs too; a run submitted before replays as it ran.
        const all = (input.revision ?? 1) >= 2;
        const reviewed = input.items.filter((i) => i.kind === "transport" || all);
        const results = await Promise.all(
          reviewed.map((t) =>
            ctx.child<ReviewResult>(
              "reviewChange",
              `${ctx.runId}:review:${t.id}`,
              (t.kind === "transport"
                ? { releaseId, itemId: t.id, transport: t.ref, target: stage.target }
                : {
                    releaseId,
                    itemId: t.id,
                    transport: t.ref,
                    target: stage.target,
                    kind: t.kind,
                    version: t.version,
                  }) satisfies ReviewInput,
            ),
          ),
        );
        const blocking = results.filter((r) => r.decision === "BLOCK");
        const detail = { reviews: results, blocking: blocking.map((b) => b.transport) };
        if (blocking.length) {
          const stop = await blocked(stage, detail);
          if (stop) return finish(stop);
        } else await update(stage, "passed", detail);
        break;
      }
      case "plan": {
        const r = await ctx.activity<PlanResult>(ACTIVITIES.plan, { releaseId, target: stage.target });
        if (r.order.length) order = r.order;
        if (!r.ok) {
          const stop = await blocked(stage, { problems: r.problems, order });
          if (stop) return finish(stop);
        } else await update(stage, "passed", { order });
        break;
      }
      case "simulate": {
        const r = await ctx.activity<SimulateResult>(ACTIVITIES.simulate, {
          releaseId,
          system: stage.system,
          order,
        });
        if (!r.ok) {
          const stop = await blocked(stage, { maxRc: r.maxRc, problems: r.problems });
          if (stop) return finish(stop);
        } else await update(stage, "passed", { maxRc: r.maxRc });
        break;
      }
      case "approval": {
        const d = await approval(stage);
        if (d === "reject") {
          await update(stage, "rejected");
          return finish("rejected");
        }
        if (d === "rolled_back") return rollBack(stage, [...deployed], { requested: rollback?.reason });
        if (d !== "approve") return finish(d);
        await update(stage, "passed", undefined, "running");
        break;
      }
      case "policy": {
        const r = await ctx.activity<PolicyStageResult>(ACTIVITIES.policy, {
          releaseId,
          stageId: stage.id,
          system: stage.system,
        });
        const detail = {
          decisionId: r.decisionId,
          deny: r.deny,
          warn: r.warn,
          problems: r.deny.map((f) => f.message),
        };
        if (!r.allow) {
          const stop = await blocked(stage, detail);
          if (stop) return finish(stop);
        } else await update(stage, "passed", detail);
        break;
      }
      case "window": {
        if (input.kind === "urgent") {
          await update(stage, "skipped", { reason: "urgent fix" });
          break;
        }
        for (;;) {
          const w = await ctx.activity<WindowResult>(ACTIVITIES.window, { releaseId, system: stage.system });
          if (w.openNow) {
            await update(stage, "passed", { closesAt: w.closesAt });
            break;
          }
          await update(stage, "waiting", { opensAt: w.opensAt, freeze: w.freeze }, "waiting");
          const seen = calendarChanges;
          await ctx.waitUntil(
            () =>
              overrides.has(stage.id) ||
              cancel !== undefined ||
              (rollback !== undefined && deployed.length > 0) ||
              calendarChanges !== seen,
            w.opensAt,
          );
          if (cancel) return finish("cancelled");
          if (rollback && deployed.length)
            return rollBack(stage, [...deployed], { requested: rollback.reason });
          if (overrides.has(stage.id)) {
            await update(stage, "overridden", { override: overrides.get(stage.id)?.overrideId }, "running");
            break;
          }
          // The window opened, or the calendar changed: look again (a freeze may have been booked, or
          // an earlier window).
        }
        await update(undefined, undefined, undefined, "running");
        break;
      }
      case "deploy": {
        const here: Deployed[] = [];
        for (const id of order) {
          const item = items.get(id);
          if (!item) continue;
          const key = `${releaseId}:${stage.system}:${item.id}`;
          let r: DeployResult;
          try {
            r = await ctx.activity<DeployResult>(
              ACTIVITIES.deploy(item.kind),
              { releaseId, item, system: stage.system },
              { key, maxAttempts: 5, backoffMs: 5_000, timeoutMs: 15 * 60_000 },
            );
          } catch (e) {
            if (!(e instanceof ActivityFailure)) throw e;
            return rollBack(stage, here, { item: item.ref, error: e.failure.message });
          }
          if (!r.ok) return rollBack(stage, here, { item: item.ref, rc: r.rc, error: r.message });
          const d = { item, system: stage.system, deploymentId: r.deploymentId, key };
          here.push(d);
          deployed.push(d);
          await update(stage, "running", { done: here.length, of: order.length, last: item.ref, rc: r.rc });
        }
        await update(stage, "passed", { deployments: here.map((d) => d.deploymentId) });
        break;
      }
      case "verify": {
        const mine = deployed.filter((d) => d.system === stage.system);
        const r = await ctx.activity<VerifyResult>(ACTIVITIES.verify, {
          releaseId,
          system: stage.system,
          deploymentIds: mine.map((d) => d.deploymentId),
        });
        if (!r.ok) return rollBack(stage, mine, { problems: r.problems });
        await update(stage, "passed");
        break;
      }
      case "post_review": {
        await update(undefined, undefined, undefined, "deployed");
        const d = await approval(stage);
        if (d === "rolled_back") return rollBack(stage, [...deployed], { requested: rollback?.reason });
        await update(stage, d === "reject" ? "rejected" : "passed", { decision: d });
        break;
      }
    }
  }
  return finish("done");
}

export interface RollbackInput {
  releaseId: string;
  reason: string;
  /** What the release deployed and is still in place, in deploy order. */
  deployments: Array<{ deploymentId: string; item: ReleaseItem; system: string }>;
}

/**
 * Rolls a finished release back on request: undoes its deploys newest first, under the same keys
 * the release workflow would have used, so an undo that already happened isn't repeated.
 */
export async function rollbackWorkflow(ctx: WorkflowContext, input: RollbackInput): Promise<ReleaseOutcome> {
  const rolledBack: string[] = [];
  let ok = true;
  for (const d of [...input.deployments].reverse()) {
    try {
      await ctx.activity(
        ACTIVITIES.undeploy(d.item.kind),
        { releaseId: input.releaseId, item: d.item, system: d.system, deploymentId: d.deploymentId },
        { key: `${input.releaseId}:${d.system}:${d.item.id}:undo`, maxAttempts: 10, backoffMs: 5_000 },
      );
      rolledBack.push(d.deploymentId);
    } catch (e) {
      if (!(e instanceof ActivityFailure)) throw e;
      ok = false;
    }
  }
  const status: ReleaseStatus = ok ? "rolled_back" : "rollback_failed";
  await ctx.activity(ACTIVITIES.update, { releaseId: input.releaseId, status });
  return {
    status,
    deployed: input.deployments
      .filter((d) => !rolledBack.includes(d.deploymentId))
      .map((d) => d.deploymentId),
    rolledBack,
  };
}

/** One child per reviewed item: the gate's review of the change against the target (plan C.2, P11). */
export async function reviewChangeWorkflow(ctx: WorkflowContext, input: ReviewInput): Promise<ReviewResult> {
  return ctx.activity<ReviewResult>(ACTIVITIES.review, input, { timeoutMs: 5 * 60_000 });
}

async function webhook(ctx: WorkflowContext, input: { id: string }) {
  return ctx.activity("webhook.deliver", input, {
    key: input.id,
    maxAttempts: 5,
    backoffMs: 2000,
    timeoutMs: 20000,
  });
}
export const releaseWorkflows = {
  webhook,
  release: releaseWorkflow,
  reviewChange: reviewChangeWorkflow,
  rollback: rollbackWorkflow,
};
