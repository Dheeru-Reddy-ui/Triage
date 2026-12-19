/** How the release screens name statuses, stages and roles (I.4 screens 5 and 6). */
import type { ReleaseStage, ReleaseStatus, StageStatus } from "./types";

export type Tone = "neutral" | "accent" | "pass" | "warn" | "block" | "outline";

export const RELEASE_STATUS: Record<ReleaseStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "outline" },
  running: { label: "Running", tone: "accent" },
  waiting: { label: "Waiting", tone: "warn" },
  blocked: { label: "Blocked", tone: "block" },
  deployed: { label: "Deployed", tone: "pass" },
  done: { label: "Done", tone: "pass" },
  rejected: { label: "Rejected", tone: "block" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  rolled_back: { label: "Rolled back", tone: "warn" },
  rollback_failed: { label: "Rollback failed", tone: "block" },
};

export const STAGE_STATUS: Record<StageStatus, { label: string; tone: Tone }> = {
  pending: { label: "Pending", tone: "outline" },
  running: { label: "Running", tone: "accent" },
  waiting: { label: "Waiting", tone: "warn" },
  passed: { label: "Passed", tone: "pass" },
  blocked: { label: "Blocked", tone: "block" },
  overridden: { label: "Overridden", tone: "warn" },
  failed: { label: "Failed", tone: "block" },
  skipped: { label: "Skipped", tone: "neutral" },
  rejected: { label: "Rejected", tone: "block" },
  rolled_back: { label: "Rolled back", tone: "warn" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export const ROLE: Record<string, string> = {
  admin: "Admin",
  release_manager: "Release manager",
  cab: "CAB",
  qa: "QA",
  developer: "Developer",
  auditor: "Auditor",
};
export const roleName = (r: string | null | undefined) => (r ? (ROLE[r] ?? r) : "");

/** A release that can still change: it shows live progress and offers actions. */
export const OPEN: ReadonlySet<ReleaseStatus> = new Set([
  "draft",
  "running",
  "waiting",
  "blocked",
  "deployed",
]);

const sys = (s: ReleaseStage) => {
  const spec = s.spec as { system?: string; target?: string } | null;
  return spec?.system ?? spec?.target ?? "";
};

export function stageTitle(s: ReleaseStage): string {
  switch (s.kind) {
    case "validate":
      return "Validate";
    case "review":
      return `Review for ${sys(s)}`;
    case "plan":
      return `Plan for ${sys(s)}`;
    case "simulate":
      return `Simulate in ${sys(s)}`;
    case "approval":
      return `${roleName((s.spec as { role?: string } | null)?.role)} approval`;
    case "window":
      return `Window in ${sys(s)}`;
    case "policy":
      return `Policy for ${sys(s)}`;
    case "deploy":
      return `Deploy to ${sys(s)}`;
    case "verify":
      return `Check ${sys(s)}`;
    case "post_review":
      return `${roleName((s.spec as { role?: string } | null)?.role)} review after deploy`;
  }
}

const n = (v: unknown) => (typeof v === "number" ? v : undefined);
const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(String) : []);

/** One line on where a stage stands, from what the workflow recorded. Times are ISO for <LocalTime>. */
export function stageNote(s: ReleaseStage): { text: string; at?: string | undefined } {
  const d = s.detail ?? {};
  if (s.status === "blocked" || s.status === "failed") {
    const problems = list(d.problems);
    if (problems.length)
      return { text: problems[0] + (problems.length > 1 ? ` (+${problems.length - 1} more)` : "") };
    if (typeof d.error === "string") return { text: `${String(d.item ?? "")} ${d.error}`.trim() };
    const blocking = list(d.blocking);
    if (blocking.length) return { text: `The gate blocks ${blocking.join(", ")}` };
    return { text: STAGE_STATUS[s.status].label };
  }
  if (s.status === "waiting" && (s.kind === "approval" || s.kind === "post_review")) {
    const esc = n(d.escalated);
    return {
      text: `${esc ? `Escalated to ${roleName(String(d.escalatedTo ?? ""))}; ` : ""}due`,
      at: n(d.dueAt) ? new Date(n(d.dueAt) as number).toISOString() : (s.request?.dueAt ?? undefined),
    };
  }
  if (s.status === "waiting" && s.kind === "window") {
    const freeze = d.freeze as { reason?: string } | undefined;
    const opens = n(d.opensAt);
    if (!opens)
      return {
        text: freeze?.reason
          ? `Frozen (${freeze.reason}); no window in the next 60 days`
          : "No window in the next 60 days",
      };
    return {
      text: freeze?.reason ? `Frozen (${freeze.reason}); next window` : "Next window",
      at: new Date(opens).toISOString(),
    };
  }
  if (s.kind === "deploy" && (s.status === "running" || s.status === "passed")) {
    const done = n(d.done);
    const of = n(d.of);
    if (s.status === "running" && done !== undefined && of !== undefined)
      return { text: `${done} of ${of} imported` };
    const deps = list(d.deployments);
    if (deps.length) return { text: `${deps.length} deployed` };
  }
  if (s.kind === "simulate" && n(d.maxRc) !== undefined) return { text: `Highest RC ${n(d.maxRc)}` };
  if (s.kind === "plan" && list(d.order).length) return { text: `${list(d.order).length} in order` };
  if (s.kind === "review" && Array.isArray(d.reviews)) {
    const r = d.reviews as Array<{ decision?: string }>;
    return { text: `${r.length} reviewed, ${r.filter((x) => x.decision === "BLOCK").length} blocked` };
  }
  if (s.kind === "policy" && s.status === "passed") {
    const warn = (Array.isArray(d.warn) ? d.warn : []) as Array<{ message?: string }>;
    if (warn.length)
      return {
        text: `Allowed, ${warn.length} warning${warn.length === 1 ? "" : "s"}: ${warn[0]?.message ?? ""}`,
      };
    return { text: "Allowed" };
  }
  if (s.status === "overridden") return { text: "Overridden with a justification" };
  if (s.status === "skipped" && typeof d.reason === "string") return { text: `Skipped: ${d.reason}` };
  if (s.status === "rolled_back")
    return { text: `Rolled back ${n(d.undone) ?? 0} deploy${n(d.undone) === 1 ? "" : "s"}` };
  return { text: STAGE_STATUS[s.status].label };
}

/** How an approval was given, for <ApprovalSignature>. */
export function methodOf(via: string): "passkey" | "slack" | "teams" | "email" | "app" | "link" {
  if (via === "slack" || via === "teams" || via === "email" || via === "passkey") return via;
  return via === "phone" ? "link" : "app";
}
