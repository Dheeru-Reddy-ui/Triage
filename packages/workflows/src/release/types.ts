/** The release workflow's contract (plan P8): input, stages, signals and the activities it calls. */

export type ItemKind = "transport" | "cpi_package" | "mta_archive";
export const ITEM_KINDS: readonly ItemKind[] = ["transport", "cpi_package", "mta_archive"];

/** One thing a release ships: an ABAP transport, a CPI package or an MTA archive. */
export interface ReleaseItem {
  id: string;
  kind: ItemKind;
  /** Transport number, CPI package id or MTA id. */
  ref: string;
  version?: string | undefined;
}

/**
 * The stages a release goes through, in order. A workspace configures its own list; the defaults are
 * in `templates.ts`.
 */
export type StageSpec =
  | { id: string; kind: "validate" }
  | { id: string; kind: "review"; target: string }
  | { id: string; kind: "plan"; target: string }
  | { id: string; kind: "simulate"; system: string }
  | { id: string; kind: "approval"; role: string; slaHours: number; escalateTo: string }
  | { id: string; kind: "window"; system: string }
  /** The release policy (P9) decides whether the release may go to `system`. */
  | { id: string; kind: "policy"; system: string }
  | { id: string; kind: "deploy"; system: string }
  | { id: string; kind: "verify"; system: string }
  | { id: string; kind: "post_review"; role: string; withinHours: number; escalateTo: string };

export type StageKind = StageSpec["kind"];

export interface ReleaseInput {
  releaseId: string;
  name: string;
  /** An urgent fix takes the short route: one approval, no window, and a review within a day after. */
  kind: "normal" | "urgent";
  items: ReleaseItem[];
  stages: StageSpec[];
  /** SHA-256 of the release manifest; an approval counts only for the manifest its approver saw. */
  manifestHash: string;
  /**
   * The workflow revision the release was submitted under. 2 (P11): the review stage reviews CPI
   * packages and MTAs too. A run submitted before replays as it first ran.
   */
  revision?: number | undefined;
}

/** The revision a release submitted now runs under. */
export const RELEASE_REVISION = 2;

export type StageStatus =
  | "pending"
  | "running"
  | "waiting"
  | "passed"
  | "blocked"
  | "overridden"
  | "failed"
  | "skipped"
  | "rejected"
  | "rolled_back"
  | "cancelled";

export type ReleaseStatus =
  | "running"
  | "waiting"
  | "blocked"
  | "deployed"
  | "done"
  | "rejected"
  | "rolled_back"
  | "rollback_failed"
  | "cancelled";

// Signals. The API checks who may send each before it does.
export interface ApprovalSignal {
  stageId: string;
  approvalId: string;
  decision: "approve" | "reject";
  actor: string;
  manifestHash: string;
}
export interface OverrideSignal {
  stageId: string;
  overrideId: string;
  actor: string;
}
export interface DelegateSignal {
  stageId: string;
  from?: string | undefined;
  to: string;
  actor: string;
}
export interface CancelSignal {
  actor: string;
  reason: string;
}
export interface RollbackSignal {
  actor: string;
  reason: string;
}

export const SIGNALS = {
  approve: "approve",
  override: "override",
  delegate: "delegate",
  cancel: "cancel",
  rollback: "rollback",
  /** The change calendar changed: a release waiting for its window looks again. */
  calendar: "calendar",
} as const;

// Activities: names and payloads. `services` implements them against the database and the targets.
export interface UpdateInput {
  releaseId: string;
  stage?: { id: string; status: StageStatus; detail?: Record<string, unknown> | undefined } | undefined;
  status?: ReleaseStatus | undefined;
}
export interface ValidateResult {
  ok: boolean;
  problems: string[];
}
export interface ReviewInput {
  releaseId: string;
  itemId: string;
  /** The item's ref: a transport number, or a CPI package or MTA id. */
  transport: string;
  target: string;
  /** Absent: a transport (revision 1 reviews only those). */
  kind?: ItemKind | undefined;
  version?: string | undefined;
}
export interface ReviewResult {
  itemId: string;
  /** The item's ref. */
  transport: string;
  decision: "PASS" | "WARN" | "BLOCK";
  reviewId?: string | undefined;
  findings: number;
  /** Release items the change was reviewed after: the planner imports them first. */
  after?: string[] | undefined;
  /** Why it blocks, one line per blocker. */
  blockers?: string[] | undefined;
  /** What was reviewed, when it isn't the change itself (an artifact the landscape doesn't model). */
  note?: string | undefined;
}
export interface PlanResult {
  ok: boolean;
  /** Item ids in deploy order. */
  order: string[];
  problems: string[];
}
export interface SimulateResult {
  ok: boolean;
  maxRc: number;
  problems: string[];
}
export interface ApprovalRequest {
  releaseId: string;
  stageId: string;
  role: string;
  dueAt: number;
  /** After the deploy: an urgent fix's required review. */
  afterDeploy?: boolean | undefined;
}
export interface EscalateInput {
  releaseId: string;
  stageId: string;
  escalateTo: string;
  level: number;
}
export interface WindowResult {
  /** The system may take imports now. */
  openNow: boolean;
  /** Next opening (epoch ms), when not open now; undefined when no window opens in the next 60 days. */
  opensAt?: number | undefined;
  closesAt?: number | undefined;
  /** The freeze that holds the release back, if one does. */
  freeze?: { reason: string; until: number } | undefined;
}
export interface PolicyStageInput {
  releaseId: string;
  stageId: string;
  system: string;
}
export interface PolicyFindingView {
  control: string;
  rule: string;
  message: string;
  subject?: string | undefined;
}
export interface PolicyStageResult {
  allow: boolean;
  deny: PolicyFindingView[];
  warn: PolicyFindingView[];
  /** The recorded decision. */
  decisionId?: string | undefined;
}
export interface DeployInput {
  releaseId: string;
  item: ReleaseItem;
  system: string;
}
export interface DeployResult {
  ok: boolean;
  /** ABAP import return code; CPI and MTA report 0 or 8. */
  rc: number;
  deploymentId: string;
  message: string;
}
export interface UndeployInput extends DeployInput {
  deploymentId: string;
}
export interface VerifyInput {
  releaseId: string;
  system: string;
  deploymentIds: string[];
}
export interface VerifyResult {
  ok: boolean;
  problems: string[];
}

export const ACTIVITIES = {
  update: "release.update",
  validate: "release.validate",
  review: "release.review",
  plan: "release.plan",
  simulate: "release.simulate",
  requestApproval: "release.requestApproval",
  acceptApproval: "release.acceptApproval",
  escalate: "release.escalate",
  delegate: "release.delegate",
  window: "release.window",
  policy: "release.policy",
  verify: "release.verify",
  deploy: (k: ItemKind) => `deploy.${k}`,
  undeploy: (k: ItemKind) => `undeploy.${k}`,
} as const;

export interface ReleaseOutcome {
  status: ReleaseStatus;
  /** Deployment ids still in place at the end. */
  deployed: string[];
  rolledBack: string[];
}
