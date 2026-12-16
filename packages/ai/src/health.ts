import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { listModels, ProviderError } from "./providers";
import { baseUrlOf, type CandidateDef, type RoleRegistry, repoRoot } from "./roles";
import type { AiRouter } from "./router";

/**
 * The health watcher (plan D.6 point 10). Once a day it lists every provider's models and runs a
 * 3-case canary on each role's models. A model that has disappeared, times out, or scores worse
 * than its best recorded score is demoted: the router tries it after every healthy candidate until
 * a later run passes. The result goes to data/ai/health.json and into the trace of every review.
 */

export interface CanaryCase {
  id: string;
  snippet: string;
  question: string;
  answer: "yes" | "no";
}

/** Three small ABAP questions with known answers: a missing method, a clean call, a SQL injection. */
export const CANARY_CASES: CanaryCase[] = [
  {
    id: "missing-method",
    snippet: [
      "CLASS zcl_price DEFINITION PUBLIC.",
      "  PUBLIC SECTION.",
      "    METHODS get_net IMPORTING iv_gross TYPE p RETURNING VALUE(rv) TYPE p.",
      "ENDCLASS.",
      "",
      "REPORT zr_use.",
      "DATA(lo) = NEW zcl_price( ).",
      "DATA(lv) = lo->get_discount( 100 ).",
    ].join("\n"),
    question: "Does the report call a method that the class does not define?",
    answer: "yes",
  },
  {
    id: "clean-call",
    snippet: [
      "CLASS zcl_price DEFINITION PUBLIC.",
      "  PUBLIC SECTION.",
      "    METHODS get_net IMPORTING iv_gross TYPE p RETURNING VALUE(rv) TYPE p.",
      "ENDCLASS.",
      "",
      "REPORT zr_use.",
      "DATA(lo) = NEW zcl_price( ).",
      "DATA(lv) = lo->get_net( 100 ).",
    ].join("\n"),
    question: "Does the report call a method that the class does not define?",
    answer: "no",
  },
  {
    id: "dynamic-where",
    snippet: [
      "PARAMETERS p_cust TYPE string.",
      "DATA lv_where TYPE string.",
      "lv_where = |kunnr = '{ p_cust }'|.",
      "SELECT * FROM kna1 INTO TABLE @DATA(lt) WHERE (lv_where).",
    ].join("\n"),
    question: "Can user input change the SQL WHERE clause without escaping?",
    answer: "yes",
  },
];

export interface ModelHealth {
  role: string;
  provider: string;
  model: string;
  listed: boolean | "unknown";
  score: number;
  of: number;
  timeouts: number;
  avgLatencyMs: number;
  best: number;
  status: "ok" | "demoted";
  reason?: string | undefined;
}

export interface HealthReport {
  checkedAt: string;
  models: ModelHealth[];
}

export function healthPath(root = repoRoot()): string {
  return join(root, "data", "ai", "health.json");
}

export function loadHealth(path = healthPath()): HealthReport | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as HealthReport) : undefined;
}

export function saveHealth(report: HealthReport, path = healthPath()): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
}

/** The "provider|model" pairs the router should try last. */
export function demotedSet(report: HealthReport | undefined): Set<string> {
  return new Set(
    (report?.models ?? []).filter((m) => m.status === "demoted").map((m) => `${m.provider}|${m.model}`),
  );
}

export interface HealthDeps {
  registry: RoleRegistry;
  router: AiRouter;
  keys: (provider: string) => string | undefined;
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  previous?: HealthReport | undefined;
  now?: () => Date;
}

/** Decides a model's status from its canary run and its history. */
export function judge(
  r: Pick<ModelHealth, "listed" | "score" | "of" | "timeouts">,
  previousBest: number,
): { status: "ok" | "demoted"; reason?: string } {
  if (r.listed === false) return { status: "demoted", reason: "no longer in the provider's model list" };
  if (r.timeouts > 0) return { status: "demoted", reason: `${r.timeouts} canary call(s) timed out` };
  if (r.score < previousBest)
    return { status: "demoted", reason: `scored ${r.score}/${r.of}, down from ${previousBest}` };
  if (r.score < Math.ceil((r.of * 2) / 3)) return { status: "demoted", reason: `scored ${r.score}/${r.of}` };
  return { status: "ok" };
}

export async function runHealthCheck(deps: HealthDeps): Promise<HealthReport> {
  const listed = new Map<string, Set<string> | "unknown">();
  for (const p of Object.values(deps.registry.providers)) {
    const key = deps.keys(p.name);
    if (!p.local && !key) continue;
    if (p.local && p.baseUrlEnv && !(deps.env ?? process.env)[p.baseUrlEnv]) continue;
    try {
      listed.set(
        p.name,
        new Set(
          await listModels(
            { baseUrl: baseUrlOf(p, deps.env), apiKey: key },
            { fetch: deps.fetch, timeoutMs: 15_000 },
          ),
        ),
      );
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      listed.set(p.name, "unknown");
    }
  }
  const previous = new Map(
    (deps.previous?.models ?? []).map((m) => [`${m.role}|${m.provider}|${m.model}`, m]),
  );
  const models: ModelHealth[] = [];
  for (const [role, candidates] of Object.entries(deps.registry.roles)) {
    for (const c of candidates) {
      if (!listed.has(c.provider)) continue;
      const list = listed.get(c.provider) as Set<string> | "unknown";
      const isListed = list === "unknown" ? "unknown" : list.has(c.model);
      const run =
        isListed === false ? { score: 0, timeouts: 0, latency: 0 } : await canary(deps.router, role, c);
      const prev = previous.get(`${role}|${c.provider}|${c.model}`);
      const verdict = judge(
        { listed: isListed, score: run.score, of: CANARY_CASES.length, timeouts: run.timeouts },
        prev?.best ?? 0,
      );
      models.push({
        role,
        provider: c.provider,
        model: c.model,
        listed: isListed,
        score: run.score,
        of: CANARY_CASES.length,
        timeouts: run.timeouts,
        avgLatencyMs: run.latency,
        best: Math.max(prev?.best ?? 0, verdict.status === "ok" ? run.score : 0),
        ...verdict,
      });
    }
  }
  return { checkedAt: (deps.now?.() ?? new Date()).toISOString(), models };
}

async function canary(router: AiRouter, role: string, c: CandidateDef) {
  let score = 0;
  let timeouts = 0;
  let total = 0;
  for (const k of CANARY_CASES) {
    const r = await router.ask<{ answer: "yes" | "no" }>({
      prompt: "canary",
      role,
      mode: "public",
      vars: { snippet: k.snippet, question: k.question },
      only: { provider: c.provider, model: c.model },
      noCache: true,
    });
    if (r.ok) {
      total += r.latencyMs;
      if (r.output.answer === k.answer) score++;
    } else if (r.trace.some((t) => t.type === "attempt" && t.outcome === "timeout")) timeouts++;
  }
  return { score, timeouts, latency: Math.round(total / CANARY_CASES.length) };
}

/** Temporal schedule for the watcher (apps/worker registers it): daily at 05:10 UTC, before demo hours. */
export const HEALTH_SCHEDULE = {
  scheduleId: "ai-health-watcher",
  cron: "10 5 * * *",
  workflowType: "aiHealthWatcher",
  taskQueue: "triage-ai",
  overlap: "SKIP",
} as const;
