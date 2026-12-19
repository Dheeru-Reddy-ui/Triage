/**
 * The audit copilot (plan P9, ADR-026): a question about the workspace's records becomes one SELECT
 * over the copilot views, run as triage_copilot in a read-only transaction under RLS, and the answer
 * cites the rows it rests on by number. Questions a template knows are answered without a model; a
 * model writes the SQL for the rest, and its answer is kept only if every row it cites exists. Each
 * question is itself an audit event, refusals included.
 */
import type { AiRouter, CopilotAnswerT, CopilotQueryT, DataMode } from "@triage/ai";
import { appendAudit, type Db, rowsOf, withCopilot, withWorkspace } from "@triage/db";
import { sql } from "drizzle-orm";
import { ServiceError } from "../errors";
import {
  type CheckedSql,
  COPILOT_FUNCTIONS,
  COPILOT_VIEWS,
  CopilotSqlError,
  capped,
  checkCopilotSql,
} from "./sql";
import { type CopilotRow, matchTemplate, plainSummary, type Summary, TEMPLATES } from "./templates";

export interface CopilotContext {
  db: Db;
  /** The workspace's model, if it has one: its own key, or the shared one within its quota. */
  router?: AiRouter | undefined;
  /** Why there's no model, when there is one but not now (the day's AI runs are used up). */
  noModel?: string | undefined;
  now?: (() => Date) | undefined;
  /** Rows an answer carries at most (200). */
  maxRows?: number | undefined;
  /** How long the query may run (5 s). */
  timeoutMs?: number | undefined;
}

export interface CopilotActor {
  type: "user" | "token" | "demo";
  id: string;
  name: string;
}

export interface CopilotWorkspace {
  id: string;
  dataMode: DataMode;
}

/** Where a cited row leads: its release, or its event in the audit log. */
export interface RowRef {
  n: number;
  release?: string;
  seq?: number;
}

export interface CopilotAnswer {
  status: "answered";
  question: string;
  via: "template" | "model";
  template?: string;
  sql: string;
  explanation?: string;
  views: string[];
  columns: string[];
  rows: CopilotRow[];
  truncated: boolean;
  answer: Summary & { by: "template" | "model" | "rows" };
  refs: RowRef[];
  model?: { provider: string; model: string; promptVersion: number };
  ms: number;
}

export interface CopilotRefusal {
  status: "refused";
  question: string;
  reason: string;
  /** The SQL that didn't pass, when a model wrote one. */
  sql?: string;
  examples: string[];
}

export type CopilotResult = CopilotAnswer | CopilotRefusal;

/** The questions the copilot answers without a model. */
export const copilotExamples = () => TEMPLATES.map((t) => ({ id: t.id, question: t.example }));

/** The views as the model's prompt describes them. */
export function describeViews(): string {
  return Object.entries(COPILOT_VIEWS)
    .map(
      ([view, cols]) =>
        `${view}\n${Object.entries(cols)
          .map(([c, d]) => `  ${c}: ${d}`)
          .join("\n")}`,
    )
    .join("\n\n");
}

class CopilotQueryError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 1000;
const MAX_JSON = 2000;

/** A value as the answer carries it: times as ISO strings, big numbers as text, long values cut. */
function clean(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (typeof v === "string") return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v;
  if (v !== null && typeof v === "object") {
    const text = JSON.stringify(v);
    return text.length > MAX_JSON ? `${text.slice(0, MAX_JSON)}…` : v;
  }
  return v;
}

interface Ran {
  rows: CopilotRow[];
  columns: string[];
  truncated: boolean;
}

async function run(c: CopilotContext, workspaceId: string, q: CheckedSql): Promise<Ran> {
  const max = Math.max(1, Math.min(1000, c.maxRows ?? 200));
  try {
    return await withCopilot(
      c.db,
      workspaceId,
      async (tx) => {
        const result = await tx.execute(sql.raw(capped(q, max + 1)));
        const all = rowsOf<CopilotRow>(result);
        const fields = (result as { fields?: Array<{ name: string }> }).fields?.map((f) => f.name);
        const rows = all
          .slice(0, max)
          .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, clean(v)])));
        return { rows, columns: fields ?? Object.keys(rows[0] ?? {}), truncated: all.length > max };
      },
      c.timeoutMs ?? 5_000,
    );
  } catch (e) {
    // Drizzle wraps the database's error ("Failed query: …"); the model needs the database's words.
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new CopilotQueryError(message.length > 300 ? `${message.slice(0, 300)}…` : message);
  }
}

/** The rows' links: a release id in the row, or the audit event's number. */
function refsOf(rows: CopilotRow[], views: string[]): RowRef[] {
  const onlyReleases = views.length === 1 && views[0] === "copilot_releases";
  const out: RowRef[] = [];
  rows.forEach((r, i) => {
    const ref: RowRef = { n: i + 1 };
    const release = typeof r.release_id === "string" ? r.release_id : onlyReleases ? r.id : undefined;
    if (typeof release === "string" && UUID.test(release)) ref.release = release;
    if (views.includes("copilot_audit_log") && typeof r.seq === "number") ref.seq = r.seq;
    if (ref.release || ref.seq !== undefined) out.push(ref);
  });
  return out;
}

/** The model's answer, if every row it cites is one it was shown and it cites at least one. */
async function modelSummary(
  c: CopilotContext,
  ws: CopilotWorkspace,
  question: string,
  q: CheckedSql,
  ran: Ran,
): Promise<
  { summary: Summary; asked: { provider: string; model: string; promptVersion: number } } | undefined
> {
  if (!c.router) return undefined;
  const shown = ran.rows.slice(0, 50);
  const asked = await c.router.ask<CopilotAnswerT>({
    prompt: "copilot-answer",
    vars: {
      question,
      sql: q.sql,
      count: String(ran.rows.length),
      more: ran.truncated || shown.length < ran.rows.length ? `, the first ${shown.length} shown` : "",
      rows:
        shown.length > 0
          ? shown.map((r, i) => `[${i + 1}] ${JSON.stringify(r).slice(0, 600)}`).join("\n")
          : "(none)",
    },
    workspace: ws.id,
    mode: ws.dataMode,
  });
  if (!asked.ok) return undefined;
  const { answer, citations } = asked.output;
  const inText = [...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  const cited = [...new Set([...inText, ...citations])].sort((a, b) => a - b);
  if (cited.some((n) => n < 1 || n > shown.length)) return undefined;
  if (shown.length > 0 && inText.length === 0) return undefined;
  return {
    summary: { text: answer, citations: cited },
    asked: { provider: asked.provider, model: asked.model, promptVersion: asked.promptVersion },
  };
}

async function record(c: CopilotContext, ws: CopilotWorkspace, actor: CopilotActor, r: CopilotResult) {
  await withWorkspace(c.db, ws.id, (tx) =>
    appendAudit(tx, ws.id, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: r.status === "answered" ? "copilot.asked" : "copilot.refused",
      subjectType: "copilot",
      data:
        r.status === "answered"
          ? {
              question: r.question,
              via: r.via,
              ...(r.template ? { template: r.template } : {}),
              sql: r.sql,
              views: r.views,
              rows: r.rows.length,
              truncated: r.truncated,
              answeredBy: r.answer.by,
              ...(r.model ? { model: `${r.model.provider}/${r.model.model}` } : {}),
            }
          : { question: r.question, reason: r.reason, ...(r.sql ? { sql: r.sql } : {}) },
      ...(c.now ? { at: c.now() } : {}),
    }),
  );
}

/** Answers a question from the workspace's records, or says why it can't. */
export async function askCopilot(
  c: CopilotContext,
  ws: CopilotWorkspace,
  actor: CopilotActor,
  question: string,
): Promise<CopilotResult> {
  const q = question.replace(/\s+/g, " ").trim();
  if (q.length < 3 || q.length > 500)
    throw new ServiceError(400, "ask a question of 3 to 500 characters", "bad_request");
  const started = performance.now();
  const now = c.now?.() ?? new Date();
  const examples = TEMPLATES.map((t) => t.example);
  const refuse = async (reason: string, rejected?: string): Promise<CopilotRefusal> => {
    const r: CopilotRefusal = {
      status: "refused",
      question: q,
      reason,
      ...(rejected ? { sql: rejected } : {}),
      examples,
    };
    await record(c, ws, actor, r);
    return r;
  };

  let result: CopilotAnswer;
  const matched = matchTemplate(q);
  if (matched) {
    const checked = checkCopilotSql(matched.template.sql(matched.params, now));
    const ran = await run(c, ws.id, checked).catch((e: unknown) => {
      // A template's SQL is ours: if the database refuses it, that's a bug (a 500), not the asker's.
      throw new Error(`the copilot's ${matched.template.id} query failed: ${(e as Error).message}`);
    });
    result = {
      status: "answered",
      question: q,
      via: "template",
      template: matched.template.id,
      sql: checked.sql,
      views: checked.views,
      ...ran,
      answer: { ...matched.template.summarize(ran.rows, matched.params), by: "template" },
      refs: refsOf(ran.rows, checked.views),
      ms: 0,
    };
  } else {
    if (!c.router)
      return refuse(
        c.noModel ??
          "the copilot answers this kind of question with a model, and none is set up for this workspace: ask one of the example questions, or add a model key in Settings",
      );
    let feedback = "";
    let last: { sql?: string; error: string } | undefined;
    let found:
      | {
          checked: CheckedSql;
          ran: Ran;
          explanation?: string | undefined;
          asked: { provider: string; model: string; promptVersion: number };
        }
      | undefined;
    for (let attempt = 0; attempt < 2 && !found; attempt++) {
      const asked = await c.router.ask<CopilotQueryT>({
        prompt: "copilot-sql",
        vars: {
          question: q,
          views: describeViews(),
          functions: COPILOT_FUNCTIONS.join(", "),
          today: now.toISOString().slice(0, 10),
          feedback,
        },
        workspace: ws.id,
        mode: ws.dataMode,
        noCache: attempt > 0,
      });
      if (!asked.ok) return refuse(`the model didn't answer: ${asked.reason}`);
      if (asked.output.type === "refuse") return refuse(asked.output.reason);
      try {
        const checked = checkCopilotSql(asked.output.sql);
        const ran = await run(c, ws.id, checked);
        found = {
          checked,
          ran,
          explanation: asked.output.explanation,
          asked: { provider: asked.provider, model: asked.model, promptVersion: asked.promptVersion },
        };
      } catch (e) {
        if (!(e instanceof CopilotSqlError || e instanceof CopilotQueryError)) throw e;
        last = { sql: asked.output.sql, error: e.message };
        feedback = `Your last query was refused: ${e.message}. Write another one that keeps to the rules, or refuse.`;
      }
    }
    if (!found) return refuse(`the model's query didn't pass: ${last?.error ?? "no query"}`, last?.sql);
    const { checked, ran } = found;
    const told = await modelSummary(c, ws, q, checked, ran);
    result = {
      status: "answered",
      question: q,
      via: "model",
      sql: checked.sql,
      ...(found.explanation ? { explanation: found.explanation } : {}),
      views: checked.views,
      ...ran,
      answer: told
        ? { ...told.summary, by: "model" }
        : { ...plainSummary(ran.rows, ran.truncated), by: "rows" },
      refs: refsOf(ran.rows, checked.views),
      model: found.asked,
      ms: 0,
    };
  }
  result.ms = Math.round(performance.now() - started);
  await record(c, ws, actor, result);
  return result;
}
