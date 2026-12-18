/** The API's response shapes the screens read (apps/api/src/landscape.ts and reviews.ts). */
import type { Decision } from "@triage/ui";

export interface LatestReview {
  id: string;
  target: string;
  decision: Decision;
  needsHuman: boolean;
  createdAt: string;
}

export interface DriftAlert {
  system: string;
  kind: "skipped_stage" | "direct_customizing" | "ahead_of_route";
  detail: string;
  transport?: string;
  object?: string;
}

export interface SystemInfo {
  sid: string;
  role: string;
  client: string;
}

export interface ChangeRow {
  id: string;
  kind: string;
  author: string;
  ticket?: string;
  description: string;
  status: string;
  exportedAt?: string;
  objects: number;
  imported: string[];
  urgent: boolean;
  latest?: LatestReview;
}

export interface ChangeList {
  about: string;
  target: string;
  systems: SystemInfo[];
  changes: ChangeRow[];
}

export interface BlastRadius {
  system: string;
  roots: string[];
  affected: Array<{ key: string; depth: number; path: string[]; entry?: string; usage30d?: number }>;
  total: number;
  entryPoints: Record<string, number>;
  usage30d: number;
  usageSynthetic: boolean;
}

export interface ChangeDetail {
  id: string;
  kind: string;
  author: string;
  ticket?: string;
  description: string;
  status: string;
  exportedAt?: string;
  tasks: Array<{ id: string; owner: string; status: string }>;
  objects: Array<{ key: string; v?: number; op: string; package: string }>;
  imported: Record<string, { rc: number; at?: string }>;
  urgent: boolean;
  target: string;
  latest?: LatestReview;
  blast: BlastRadius | null;
}

export interface Delivery {
  target: string;
  days: number;
  from: string;
  to: string;
  deployments: number;
  deploymentDays: number;
  perWeek: number;
  changes: number;
  leadTimeHours: { median: number; p90: number } | null;
  failedImports: number;
  changeFailureRate: number | null;
  weekly: Array<{ week: string; deployments: number; changes: number }>;
}

export interface Dashboard {
  about: string;
  target: string;
  days: number;
  readiness: {
    waiting: number;
    passedPrevious: number;
    previous?: string;
    reviewed: { PASS: number; WARN: number; BLOCK: number };
    needsHuman: number;
    unreviewed: number;
    next: Array<{
      id: string;
      description: string;
      author: string;
      exportedAt?: string;
      inPrevious: boolean;
      latest?: LatestReview;
    }>;
  };
  delivery: Delivery;
  heatmap: {
    systems: string[];
    checks: string[];
    cells: Array<{ system: string; check: string; findings: number; reviews: number; block: number }>;
  };
  recent: Array<{
    id: string;
    change: string;
    target: string;
    decision: Decision;
    needsHuman: boolean;
    via: string;
    createdAt: string;
  }>;
  drift: DriftAlert[];
  driftTotal: number;
}

export interface LandscapeView {
  about: string;
  systems: Array<
    SystemInfo & {
      line: string;
      components: Record<string, string>;
      imported: number;
      failed: number;
      lastImportAt?: string;
      waiting: number;
      directCustomizing: number;
    }
  >;
  routes: Array<{ line: string; systems: string[] }>;
  drift: DriftAlert[];
}

export interface ReleasePreview {
  target: string;
  route: string[];
  changes: Array<{
    id: string;
    description: string;
    author: string;
    kind: string;
    requested: boolean;
    latest?: LatestReview;
  }>;
  plan: {
    target: string;
    order: string[];
    steps: string[][];
    edges: Array<{ from: string; to: string; reason: string; object: string; detail: string }>;
    cycles: string[][];
    added: Array<{ transport: string; requiredBy: string; object: string; detail: string }>;
    blockers: Array<{ transport: string; object: string; reason: string; detail: string; ref?: string }>;
    alreadyImported: string[];
    decision: Decision;
    notes: string[];
  };
  simulation: {
    maxRc: number;
    systems: Array<{ system: string; maxRc: number; imports: SimulatedImport[] }>;
  };
}

/** One transport's simulated import into one system (packages/core/src/planner/simulate.ts). */
export interface SimulatedImport {
  transport: string;
  system: string;
  run: number;
  status: "imported" | "already_imported" | "skipped" | "failed";
  rc: number | null;
  decision: Decision | null;
  blockers: Array<{ check: string; object?: string; line?: number; message: string }>;
  warnings: number;
}

export interface ReviewSummary {
  id: string;
  change: string;
  target: string;
  decision: Decision;
  needsHuman: boolean;
  provider: string | null;
  model: string | null;
  via: string;
  createdAt: string;
}

/** The shapes of /v1/releases and friends (apps/api/src/releases.ts, packages/services/src/releases). */
export type ReleaseStatus =
  | "draft"
  | "running"
  | "waiting"
  | "blocked"
  | "deployed"
  | "done"
  | "rejected"
  | "cancelled"
  | "rolled_back"
  | "rollback_failed";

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

export interface ReleaseRow {
  id: string;
  name: string;
  kind: "normal" | "urgent";
  status: ReleaseStatus;
  items: number;
  current: { id: string; kind: string; status: StageStatus } | null;
  plannedFor: string | null;
  createdBy: string | null;
  via: string;
  createdAt: string;
  finishedAt: string | null;
}

export type StageSpec =
  | { id: string; kind: "validate" }
  | { id: string; kind: "review" | "plan"; target: string }
  | { id: string; kind: "simulate" | "window" | "deploy" | "verify"; system: string }
  | { id: string; kind: "approval"; role: string; slaHours: number; escalateTo: string }
  | { id: string; kind: "post_review"; role: string; withinHours: number; escalateTo: string };

export interface ReleaseStage {
  id: string;
  kind: StageSpec["kind"];
  status: StageStatus;
  detail: Record<string, unknown> | null;
  startedAt: string | null;
  endedAt: string | null;
  spec: StageSpec | null;
  request: {
    role: string;
    dueAt: string | null;
    afterDeploy: boolean;
    escalations: number;
    escalatedTo: string | null;
    delegatedTo: string | null;
    status: string;
  } | null;
}

export interface ReleaseDetail {
  id: string;
  name: string;
  kind: "normal" | "urgent";
  status: ReleaseStatus;
  route: { test: string; production: string };
  manifestHash: string | null;
  plannedFor: string | null;
  createdBy: string | null;
  createdById: string | null;
  via: string;
  createdAt: string | null;
  submittedAt: string | null;
  finishedAt: string | null;
  items: Array<{ id: string; kind: string; ref: string; version: string | null; title: string | null }>;
  stages: ReleaseStage[];
  approvals: Array<{
    id: string;
    stageId: string;
    decision: "approve" | "reject";
    actor: string | null;
    actorId: string;
    role: string;
    via: string;
    manifestHash: string;
    comment: string | null;
    counted: boolean;
    signed: boolean;
    at: string | null;
  }>;
  overrides: Array<{
    id: string;
    stageId: string;
    kind: string;
    actor: string | null;
    justification: string;
    at: string | null;
  }>;
  deployments: Array<{
    id: string;
    itemId: string;
    system: string;
    kind: string;
    ref: string;
    version: string | null;
    status: string;
    rc: number | null;
    message: string | null;
    at: string | null;
    rolledBackAt: string | null;
  }>;
  rollbacks: Array<{ id: string; deploymentId: string; at: string | null }>;
  notifications: Array<{
    channel: string;
    recipient: string;
    subject: string | null;
    status: string;
    error: string | null;
    at: string | null;
  }>;
}

export interface ApprovalAsk {
  releaseId: string;
  releaseName: string;
  kind: string;
  stageId: string;
  role: string;
  dueAt: string;
  afterDeploy: boolean;
  escalations: number;
}

export interface ReleaseProposal {
  status: "ready";
  route: { test: string; production: string };
  window: {
    opensAt: string;
    closesAt: string | null;
    openNow: boolean;
    freeze: { reason: string; until: string } | null;
  };
  name: string;
  items: Array<{ ref: string; description: string | null; decision: string; rc: number }>;
  left: Array<{ ref: string; reason: string }>;
  /** Waiting past the oldest the autopilot simulates: a later proposal looks at them. */
  more: number;
  notes: string[];
  basis: string;
}

/** What `/v1/releases/proposal` answers: the proposal, or 202 while TRiage still simulates it. */
export type ProposalAnswer = ReleaseProposal | { status: "preparing"; retryAfter: number };

export interface CalendarView {
  defaults: boolean;
  windows: Array<{
    id: string;
    name: string;
    systems: string[];
    days: number[];
    start: string;
    durationMinutes: number;
    timeZone: string;
    createdBy: string | null;
  }>;
  freezes: Array<{
    id: string;
    systems: string[];
    startsAt: string;
    endsAt: string;
    reason: string;
    createdBy: string | null;
  }>;
}

export interface IntegrationsView {
  slack: {
    enabled: boolean;
    teamId: string;
    channel: string;
    people: Array<{ slackUserId: string; userId: string; name: string | null }>;
  } | null;
  teams: { enabled: boolean; host: string | null } | null;
  email: { enabled: boolean; to: string[] } | null;
  server: { slack: boolean; email: boolean };
}

export interface ApprovalLinkView {
  claims: { stageId: string; expiresAt: string };
  release: ReleaseDetail;
  stage: ReleaseStage;
  canDecide: boolean;
  current: boolean;
}
