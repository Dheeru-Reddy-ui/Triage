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
  /** The target's code is still loading: the blast radius comes on a later read. */
  blastPending?: boolean;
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

/** A finding of the release policy (P9): a control, its rule, and why. */
export interface PolicyFinding {
  control: string;
  rule: string;
  level?: string | undefined;
  message: string;
  subject?: string | undefined;
}

export interface PolicyDecisionSummary {
  id: string;
  point: "approve" | "override" | "deploy" | string;
  stageId: string | null;
  actor: string | null;
  allow: boolean;
  deny: PolicyFinding[];
  warn: PolicyFinding[];
  packHash: string;
  at: string | null;
}

/** What an approver attaches for the test-evidence control. */
/** Required when the policy denies without it, recommended when it only warns. */
export type Need = "required" | "recommended" | null;

export interface ApprovalNeeds {
  signature: Need;
  evidence: Need;
}

export interface ApprovalEvidence {
  reportId?: string | undefined;
  runs?: Array<{ test: string; result: "passed" | "failed" | "skipped" }> | undefined;
  link?: string | undefined;
}

export type StageSpec =
  | { id: string; kind: "validate" }
  | { id: string; kind: "review" | "plan"; target: string }
  | { id: string; kind: "simulate" | "window" | "deploy" | "verify" | "policy"; system: string }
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
    evidence: ApprovalEvidence | null;
    at: string | null;
  }>;
  /** The release policy's decisions about this release, newest first (P9). */
  policy: PolicyDecisionSummary[];
  /** What the policy asks of each approval stage: a passkey signature, test evidence (P9). */
  needs?: Record<string, ApprovalNeeds> | undefined;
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
  /** What the policy asks of this stage's approvers (P9). */
  needs?: ApprovalNeeds | null | undefined;
}

/** The audit log (GET /v1/audit), its verification, anchors, proofs and the copilot (P9). */
export interface AuditEvent {
  seq: number;
  at: string;
  actorType: string;
  actorName: string | null;
  action: string;
  subjectType: string | null;
  subjectId: string | null;
  data: Record<string, unknown>;
  hash: string;
  prevHash: string;
}

export interface RekorCheck {
  uuid: string;
  logIndex: number;
  matches: boolean;
  included: boolean;
  checkpoint: "verified" | "unchecked" | "failed";
  set: "verified" | "unchecked" | "failed";
  reasons: string[];
  url: string | null;
  integratedTime: string | null;
}

export interface AnchorCheck {
  id: string;
  day: string;
  from: number;
  to: number;
  count: number;
  root: string;
  keyId: string;
  createdAt: string;
  eventsMatch: boolean;
  statementMatches: boolean;
  signatureValid: boolean;
  linked: boolean;
  rekor: RekorCheck | null;
  rekorError: string | null;
  ok: boolean;
  problems: string[];
}

export interface AuditVerification {
  ok: boolean;
  chain: { ok: boolean; events: number; brokenAt?: number; reason?: string };
  anchors: AnchorCheck[];
  unanchored: { from: number; to: number; count: number } | null;
  key: { id: string; publicKeyPem: string };
  checkedAt: string;
}

export interface EventProof {
  seq: number;
  hash: string;
  anchored: boolean;
  anchor?: { id: string; day: string; from: number; to: number; root: string; rekorUuid: string | null };
  index?: number;
  size?: number;
  path?: string[];
  holds?: boolean;
}

export interface AuditKeys {
  current: string;
  keys: Array<{ id: string; algorithm: "Ed25519"; publicKeyPem: string }>;
  rekor: { enabled: boolean; url: string | null; checkpointsChecked: boolean };
}

export interface CopilotExamples {
  examples: Array<{ id: string; question: string }>;
  model: "own" | "shared" | "none";
}

export type CopilotResult =
  | {
      status: "answered";
      question: string;
      via: "template" | "model";
      template?: string;
      sql: string;
      explanation?: string;
      views: string[];
      columns: string[];
      rows: Array<Record<string, unknown>>;
      truncated: boolean;
      answer: { text: string; citations: number[]; by: "template" | "model" | "rows" };
      refs: Array<{ n: number; release?: string; seq?: number }>;
      model?: { provider: string; model: string; promptVersion: number };
      ms: number;
    }
  | { status: "refused"; question: string; reason: string; sql?: string; examples: string[] };

/** The release policy (GET /v1/policies and friends, P9, ADR-025). */
export interface PolicyProblem {
  file?: string;
  line?: number;
  col?: number;
  message: string;
}

export interface PolicyTests {
  ok: boolean;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  problems: PolicyProblem[];
  failures?: Array<{ name: string; file: string; line: number; error?: string }>;
}

export interface PolicyVersion {
  id: string;
  path: string;
  version: number;
  status: "draft" | "active" | "retired";
  sourceHash: string;
  message: string | null;
  tests: PolicyTests | null;
  createdBy: string | null;
  createdAt: string;
  source?: string;
}

export interface PolicyPack {
  hash: string | null;
  problem: string | null;
  controls: Record<string, string>;
  files: Array<{
    path: string;
    test: boolean;
    builtin: boolean;
    policyId: string | null;
    version: number | null;
    source: string;
  }>;
  drafts: Array<{ id: string; path: string; version: number }>;
}

export interface PolicyFinding {
  control: string;
  rule: string;
  message: string;
  subject?: string;
}

export interface PolicyDecisionRow {
  id: string;
  releaseId: string | null;
  point: string;
  stageId: string | null;
  actor: string | null;
  allow: boolean;
  deny: PolicyFinding[];
  warn: PolicyFinding[];
  packHash: string;
  createdAt: string;
}

export interface PolicyBacktest {
  id: string;
  fromAt: string;
  toAt: string;
  packHash: string;
  decisions: number;
  denied: number;
  newlyDenied: number;
  newlyAllowed: number;
  errors: number;
  durationMs: number;
  byRule: Record<string, { deny: number; warn: number }>;
  samples: Array<{
    decisionId: string;
    releaseId: string | null;
    point: string;
    at: string;
    before: { allow: boolean; deny: string[] };
    after: { allow: boolean; deny: string[]; messages: string[] };
    error?: string;
  }>;
  createdBy?: string | null;
  createdAt?: string;
}

/** Clean core (P10, apps/api/src/cleancore.ts). */
export type CleanCoreLevel = "A" | "B" | "C" | "D";
export type LevelCounts = Record<CleanCoreLevel, number>;

export interface CleanCoreRollup {
  level: CleanCoreLevel | null;
  counts: LevelCounts;
  objects: number;
  /** Objects that use no SAP object. */
  none: number;
}

export interface CleanCoreUse {
  name: string;
  object: string;
  kind: string;
  file?: string;
  line: number;
  count: number;
  write?: true;
  level: CleanCoreLevel;
  state: string;
  reason: string;
  why: string;
  successors: string[];
  successorConcept?: string;
  successorLevels: Array<{ key: string; level: CleanCoreLevel; state: string }>;
  fixable: "rules" | "model" | null;
}

export interface CleanCoreObject {
  key: string;
  v?: number;
  cloud: boolean;
  level: CleanCoreLevel | null;
  package: string | null;
  uses: CleanCoreUse[];
}

export interface CleanCoreSystem {
  system: string;
  catalog: { commit: string | null; entries: number };
  rollup: CleanCoreRollup;
  packages: Array<CleanCoreRollup & { package: string }>;
}

export interface CleanCorePackage {
  system: string;
  package: string;
  rollup: CleanCoreRollup;
  objects: Array<{
    key: string;
    level: CleanCoreLevel | null;
    cloud: boolean;
    uses: number;
    counts: LevelCounts;
    worst: CleanCoreUse[];
  }>;
}

export interface CleanCoreChange {
  change: string;
  target: string;
  level: CleanCoreLevel | null;
  introduced: CleanCoreLevel | null;
  objects: Array<
    CleanCoreObject & {
      before: { v?: number; level: CleanCoreLevel | null } | null;
      /** Uses the change adds, as `object|r` or `object|w`. */
      introduced: string[];
      introducedLevel: CleanCoreLevel | null;
    }
  >;
}

export interface CleanCoreChanges {
  target: string;
  levels: Array<{ id: string; level: CleanCoreLevel | null; introduced: CleanCoreLevel | null }>;
}

export interface TrendPoint {
  month: string;
  counts: LevelCounts;
  none: number;
  objects: number;
  imports: number;
}

export type CleanCoreTrend =
  | { status: "ready"; system: string; package: string | null; points: TrendPoint[]; versions: number }
  | { status: "pending"; system: string; package: string | null; done: number; startedAt: string }
  | { status: "failed"; system: string; package: string | null; error: string };

export type CleanCoreFix =
  | {
      status: "verified";
      object: string;
      use: string;
      file: string;
      before: string;
      after: string;
      by: "rules" | "model";
      explanation: string;
      successor: string | null;
      levelBefore: CleanCoreLevel | null;
      levelAfter: CleanCoreLevel | null;
      check: { tool: "abaplint"; newIssues: 0; checked: number };
    }
  | {
      status: "rejected";
      object: string;
      use: string;
      by: "rules" | "model";
      reason: string;
      newIssues?: Array<{ row?: number; message: string }>;
    }
  | { status: "none"; object: string; use: string; reason: string; modelMay?: true };

/** Integration Suite and BTP (P11): /v1/integration, the iFlow page and business changes. */
export type IntegrationType = "IFLW" | "MTAR" | "EDMX";
export type ArtifactKind = "cpi_package" | "mta_archive";

export interface IntegrationChange {
  id: string;
  kind: "transport" | "iflow" | "mta";
  ticket?: string;
  description: string;
  author: string;
  status: string;
  v: number;
  version?: string;
  artifact?: { kind: ArtifactKind; ref: string; version?: string };
  /** The integration review for the target, with this workspace's parameter values. */
  decision?: "PASS" | "WARN" | "BLOCK";
}

export interface IntegrationArtifact {
  key: string;
  type: IntegrationType;
  id: string;
  name: string;
  package?: string;
  versions: Array<{ v: number; version?: string }>;
  stages: Array<{ system: string; role: string; v?: number; version?: string }>;
  changes: IntegrationChange[];
}

export interface BusinessChangeMember {
  change: string;
  kind: "transport" | "iflow" | "mta";
  description: string;
  author: string;
  status: string;
  item: { kind: "transport" | ArtifactKind; ref: string; version?: string };
  objects: string[];
  /** Absent: a transport no one has reviewed for the stage yet. */
  decision?: "PASS" | "WARN" | "BLOCK";
  reviewId?: string;
  reviewedAt?: string;
  findings: number;
  blockers: string[];
}

export interface BusinessChange {
  /** The ticket. */
  id: string;
  title: string;
  target: string;
  decision?: "PASS" | "WARN" | "BLOCK";
  ready: boolean;
  counts: { transport: number; iflow: number; mta: number };
  members: BusinessChangeMember[];
}

export interface IntegrationOverview {
  about: string;
  target: string;
  systems: Array<{ sid: string; role: string }>;
  artifacts: IntegrationArtifact[];
  businessChanges: BusinessChange[];
}

export type ParameterKind = "endpoint" | "host" | "path" | "name" | "number" | "flag" | "credential" | "text";

export interface ParameterCell {
  system: string;
  role: string;
  value?: string;
  /** manager: set in this workspace's parameter manager; environment: what the stage's tenant holds. */
  source: "manager" | "environment" | "archive" | "placeholder" | "none";
  updatedByName?: string | null;
  updatedAt?: string;
  issue?: { problem: string; message: string; required?: boolean };
}

export interface IntegrationFinding {
  check: string;
  rule?: string;
  severity: "BLOCK" | "WARN" | "INFO";
  object?: string;
  ref?: string;
  line?: number;
  message: string;
  excerpt?: string;
  fix?: string;
}

export interface IflowDetail {
  artifact: IntegrationArtifact;
  v: number;
  version: string;
  name: string;
  change?: IntegrationChange;
  adapters: Array<{
    id: string;
    type: string;
    direction: "sender" | "receiver";
    participant: string;
    version?: string;
    address?: string;
    endpoints: Array<{ system: string; value?: string }>;
  }>;
  steps: number;
  scripts: string[];
  mappings: string[];
  parameters: Array<{
    name: string;
    kind: ParameterKind;
    usedIn: string[];
    shipped?: string;
    cells: ParameterCell[];
  }>;
  drift: Array<{
    name: string;
    kind: string;
    environment: string;
    other?: string;
    value?: string;
    deployed?: string;
    message: string;
  }>;
  diff?: { system: string; from: number; to: number; changes: Array<Record<string, unknown>> };
  target: string;
  review?: {
    change: string;
    target: string;
    decision: "PASS" | "WARN" | "BLOCK";
    findings: IntegrationFinding[];
  };
}
