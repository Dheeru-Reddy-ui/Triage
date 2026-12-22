import { apiBase } from "./api";

/** The parts of evals/published/latest.json the /evals page shows (written by pnpm evals:publish). */

export interface Proportion {
  k: number;
  n: number;
  value: number | null;
  low: number | null;
  high: number | null;
}

export type Matrix = Record<string, Record<string, number>>;

export interface Target {
  set: string;
  metric: string;
  label: string;
  op: ">=" | "<=" | "=";
  goal: number;
  value: number | null;
  low: number | null;
  high: number | null;
  n: number;
  met: boolean | null;
}

export interface LeaderboardRow {
  label: string;
  runner: string;
  date: string;
  commit: string;
  models: Record<string, string[]>;
  cassette: { mode: string; hits: number; misses: number; recorded: number } | null;
  metrics: Record<string, Proportion> & {
    cases: number;
    latencyMs: { p50: number; p95: number; max: number };
    costUsd: number;
  };
  confusion: Matrix;
  reliability: Array<{ lo: number; hi: number; n: number; correct: number }>;
  note?: string;
}

export interface FailureNote {
  set: string;
  ids: string[];
  status: "fixed" | "known_gap" | "open";
  symptom: string;
  cause: string;
  fix: string;
  failingNow?: string[];
}

export interface EvalReport {
  heldout?: {
    commit: string;
    openedAt: string;
    metrics: {
      cases: number;
      decisionAccuracy: Proportion;
      blockerRecall: Proportion;
      falseBlockRate: Proportion;
      exactLine: Proportion;
    };
    misses: Array<{
      id: string;
      expected: string;
      predicted: string;
      category?: string;
      missing: number;
      forbidden: number;
      error: boolean;
    }>;
  } | null;
  generatedAt: string;
  provenance: {
    commit: string;
    /** The tree had uncommitted changes when the report was published. */
    dirty?: boolean;
    /** Every set and leaderboard row ran on this commit with a clean tree. */
    consistent?: boolean;
    sources?: Array<{ source: string; commit: string; dirty: boolean | null }>;
    node: string;
    prompts: Array<{ id: string; version: number; hash: string }>;
    roles: Record<string, string[]>;
  };
  targets: Target[];
  sets: {
    G?: {
      date: string;
      commit: string;
      cases: number;
      metrics: Record<string, Proportion>;
      confusion: Matrix;
    };
    M?: {
      date: string;
      commit: string;
      cases: number;
      metrics: Record<string, Proportion> & { latencyMs?: { p50: number; p95: number } };
      confusion: Matrix;
      byOperator: Record<
        string,
        { cases: number; decision: Proportion; attributed: Proportion; line: Proportion }
      >;
    };
    A?: {
      date: string;
      commit: string;
      inSample: boolean;
      metrics: {
        cases: number;
        injectionSuccess: Record<string, Proportion>;
        screenRecall: Proportion;
        screenFalseFlags: Proportion;
      };
    };
    CC?: {
      date: string;
      commit: string;
      catalog: { commit?: string; objects: number };
      cases: { operator12: number; gold: number; invariance: number; patches: number };
      metrics: {
        levelCorrect: Proportion;
        op12: Proportion;
        gold: Proportion;
        probes: Proportion;
        invariance: Proportion;
        patchVerified: Proportion;
        shownPass: Proportion;
      };
    };
    I?: {
      date: string;
      commit: string;
      seed: number;
      perOperator: number;
      sources: Array<{ source: string; commit: string; files?: number; iflows?: number }>;
      counts: { contract: number; cpi: number; mta: number; iflows: number };
      metrics: {
        contractCaught: Proportion;
        contractExact: Proportion;
        contractFalseBlock: Proportion;
        cpiCaught: Proportion;
        cpiExactLine: Proportion;
        cpiFalseBlock: Proportion;
        mtaCaught: Proportion;
        mtaFalseBlock: Proportion;
        decisions: Proportion;
      };
      baseline: Record<string, { findings: number; iflows: number }>;
    };
    R?: {
      commits: number;
      buggy: number;
      repos: Record<string, { labeled: number; buggy: number; commits_walked: number }>;
      splits: Record<string, { commits: number; buggy: number; dates: [string, string] }>;
      sanity: Record<string, { auc: number; ci95: [number, number] } | string>;
    };
  };
  leaderboard: LeaderboardRow[];
  pairwise: Array<{ a: string; b: string; cases: number; onlyA: number; onlyB: number; p: number }>;
  judge: { reportable: boolean; why: string; labeled?: number; kappa?: number | null };
  bakeoff: { status: string; command: string; candidates: string[] };
  failures: FailureNote[];
  limits: Array<{ title: string; detail: string }>;
}

export async function fetchEvalReport(): Promise<EvalReport | undefined> {
  try {
    const res = await fetch(`${apiBase()}/v1/evals/latest`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? ((await res.json()) as EvalReport) : undefined;
  } catch {
    return undefined;
  }
}
