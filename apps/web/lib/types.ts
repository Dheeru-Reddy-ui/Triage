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
