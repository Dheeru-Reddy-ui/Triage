/**
 * What the audit copilot may run (plan P9, ADR-026): one SELECT over the `copilot_*` views, with the
 * functions listed here, no comments, no parameters, no catalogs. This is the allowlist on top of the
 * database's own walls: the query runs as triage_copilot in a read-only transaction with a statement
 * timeout, and RLS keeps it inside the workspace (withCopilot). A query that passes gets a row cap.
 */

/** The views and their columns: the copilot's whole world, and what its prompt describes. */
export const COPILOT_VIEWS: Record<string, Record<string, string>> = {
  copilot_audit_log: {
    seq: "the event's number in the workspace's hash chain",
    at: "when (timestamptz)",
    actor_type: "user, token, demo or system (TRiage itself, e.g. the release workflow)",
    actor_name: "who",
    action: "what, e.g. release.created, release.approved, release.override, policy.denied, evidence.packed",
    subject_type: "e.g. release, policy, review",
    subject_id: "the subject's id",
    data: "details (jsonb)",
  },
  copilot_releases: {
    id: "release id",
    name: "release name",
    kind: "normal or urgent",
    status:
      "draft, running, waiting, blocked, deployed, done, rejected, rolled_back, rollback_failed or cancelled",
    created_by_name: "who created it",
    via: "how it was created: ui, api or autopilot",
    planned_for: "the window it was planned for",
    created_at: "created",
    submitted_at: "submitted",
    finished_at: "finished",
  },
  copilot_release_items: {
    id: "item id",
    release_id: "release id",
    position: "deploy order",
    kind: "transport, iflow or mta",
    ref: "e.g. a transport number",
    version: "version",
    title: "title",
  },
  copilot_approvals: {
    id: "approval id",
    release_id: "release id",
    stage_id: "e.g. approve-qa, approve-cab, post-review",
    decision: "approve or reject",
    approver: "who decided",
    role: "the stage's role: qa, cab, admin",
    via: "ui, phone, slack, teams, email or api",
    signed: "signed with a passkey over the manifest (boolean)",
    has_evidence: "test evidence attached (boolean)",
    comment: "comment",
    at: "when",
  },
  copilot_deployments: {
    id: "deployment id",
    release_id: "release id",
    item_id: "item id",
    system: "target system, e.g. K4Q or K4P",
    kind: "item kind",
    ref: "item ref",
    version: "version",
    status: "deployed, failed or rolled_back",
    rc: "SAP return code",
    message: "message",
    deployed_at: "deployed",
    rolled_back_at: "rolled back (null if not)",
    created_at: "created",
  },
  copilot_overrides: {
    id: "override id",
    release_id: "release id",
    stage_id: "the stage gone past",
    kind: "block (went past a stage that failed or was denied) or window (deployed outside the change window)",
    actor_name: "who",
    justification: "why",
    at: "when",
  },
  copilot_policy_decisions: {
    id: "decision id",
    release_id: "release id",
    point: "approve, override or deploy",
    stage_id: "stage",
    actor_name: "who it decided about",
    allow: "allowed (boolean)",
    deny: "denying findings (jsonb array of {control, rule, message})",
    warn: "warnings (jsonb array)",
    pack_hash: "the policy pack's hash",
    at: "when",
  },
  copilot_reviews: {
    id: "review id",
    change: "the change reviewed, e.g. a transport",
    system: "system",
    decision: "PASS, WARN or BLOCK",
    risk: "risk score",
    needs_human: "needs a person (boolean)",
    via: "how the review was asked for, e.g. ui, cli, api or webhook",
    at: "when",
  },
};

const FUNCTIONS = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "coalesce",
  "nullif",
  "greatest",
  "least",
  "lower",
  "upper",
  "length",
  "trim",
  "substr",
  "substring",
  "left",
  "right",
  "concat",
  "replace",
  "strpos",
  "split_part",
  "date_trunc",
  "date_part",
  "extract",
  "to_char",
  "now",
  "age",
  "abs",
  "round",
  "floor",
  "ceil",
  "jsonb_array_length",
  "jsonb_array_elements",
  "jsonb_array_elements_text",
  "jsonb_extract_path_text",
  "jsonb_typeof",
  "string_agg",
  "array_agg",
  "bool_and",
  "bool_or",
  "every",
  "row_number",
  "rank",
  "dense_rank",
  "lag",
  "lead",
  "percentile_cont",
  "percentile_disc",
  "make_interval",
]);

/** The functions a query may call, as the model's prompt lists them. */
export const COPILOT_FUNCTIONS: readonly string[] = [...FUNCTIONS].sort();

/** Set-returning functions that may stand where a table does. */
const TABLE_FUNCTIONS = new Set(["jsonb_array_elements", "jsonb_array_elements_text"]);

const KEYWORDS = new Set(
  (
    "select from where group by having order asc desc nulls first last limit offset as and or not in is " +
    "null true false like ilike similar between case when then else end distinct on join inner left right " +
    "full outer cross natural using with union all intersect except exists any some cast interval lateral " +
    "over partition rows range preceding following current row unbounded filter within at time zone " +
    "date timestamp timestamptz text int integer bigint numeric boolean jsonb varchar day days hour hours " +
    "minute minutes month months week weeks year years escape fetch next only ties"
  ).split(" "),
);

/**
 * Words that never belong in a question to the audit log. Columns named like keywords (role, system,
 * comment) stay allowed; the read-only transaction refuses any write these would miss.
 */
const BANNED = new Set(
  (
    "insert update delete merge create alter drop truncate grant revoke copy call do execute prepare " +
    "deallocate set reset lock vacuum analyze explain listen notify unlisten load refresh discard " +
    "checkpoint cluster security into returning import table session user current_user session_user " +
    "current_setting set_config"
  ).split(" "),
);

type Tok =
  | { t: "word"; v: string }
  | { t: "qident"; v: string }
  | { t: "str" }
  | { t: "num" }
  | { t: "op"; v: string };

export class CopilotSqlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CopilotSqlError";
  }
}

const OPS = [
  "->>",
  "#>>",
  "!~~*",
  "!~~",
  "~~*",
  "!~*",
  "::",
  "->",
  "#>",
  "<>",
  "!=",
  "<=",
  ">=",
  "||",
  "@>",
  "<@",
  "~~",
  "~*",
  "!~",
];

function tokens(sql: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (sql.startsWith("--", i) || sql.startsWith("/*", i))
      throw new CopilotSqlError("comments aren't allowed");
    if (c === "'") {
      let j = i + 1;
      for (;;) {
        if (j >= sql.length) throw new CopilotSqlError("a string isn't closed");
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") j += 2;
          else break;
        } else j++;
      }
      out.push({ t: "str" });
      i = j + 1;
      continue;
    }
    if (c === '"') {
      const j = sql.indexOf('"', i + 1);
      if (j < 0) throw new CopilotSqlError("a quoted name isn't closed");
      out.push({ t: "qident", v: sql.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (c === "$") throw new CopilotSqlError("parameters and dollar quotes aren't allowed");
    const num = /^\d+(\.\d+)?/.exec(sql.slice(i));
    if (num) {
      out.push({ t: "num" });
      i += num[0].length;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i));
    if (word) {
      out.push({ t: "word", v: word[0].toLowerCase() });
      i += word[0].length;
      continue;
    }
    const op = OPS.find((o) => sql.startsWith(o, i));
    if (op) {
      out.push({ t: "op", v: op });
      i += op.length;
      continue;
    }
    if ("(),.;=<>+-*/%[]~".includes(c)) {
      out.push({ t: "op", v: c });
      i++;
      continue;
    }
    throw new CopilotSqlError(`"${c}" isn't allowed`);
  }
  return out;
}

export interface CheckedSql {
  /** The query as given, without a trailing semicolon. */
  sql: string;
  /** The views it reads. */
  views: string[];
}

/** Checks a query against the allowlist; throws CopilotSqlError with the reason when it fails. */
export function checkCopilotSql(input: string): CheckedSql {
  const text = input.trim().replace(/;\s*$/, "");
  if (!text) throw new CopilotSqlError("the query is empty");
  if (text.length > 4000) throw new CopilotSqlError("the query is longer than 4,000 characters");
  // E'…' strings read backslash escapes, so a quote could end a string where the tokenizer doesn't
  // see it end. With no backslash anywhere, every string ends where it seems to.
  if (text.includes("\\")) throw new CopilotSqlError("backslashes aren't allowed");
  const toks = tokens(text);
  const first = toks[0];
  if (!(first?.t === "word" && (first.v === "select" || first.v === "with")))
    throw new CopilotSqlError("only a SELECT (or WITH … SELECT) is allowed");
  // Names a WITH clause defines may be read like views.
  const ctes = new Set<string>();
  for (let k = 0; k + 2 < toks.length; k++) {
    const a = toks[k];
    const b = toks[k + 1];
    const c = toks[k + 2];
    const prev = toks[k - 1];
    if (
      a?.t === "word" &&
      b?.t === "word" &&
      b.v === "as" &&
      c?.t === "op" &&
      c.v === "(" &&
      (prev?.t === "word" ? prev.v === "with" || prev.v === "recursive" : prev?.t === "op" && prev.v === ",")
    )
      ctes.add(a.v);
  }
  const views = new Set<string>();
  let depth = 0;
  /** At each depth: whether a comma there starts another relation (the FROM list, joins and all). */
  const fromAt: boolean[] = [false];
  /** At each depth: whether the parentheses are a function's (EXTRACT(… FROM …) names no relation). */
  const callAt: boolean[] = [false];
  let expectRelation = false;
  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k] as Tok;
    const next = toks[k + 1];
    const prev = toks[k - 1];
    if (tok.t === "op") {
      if (tok.v === ";") throw new CopilotSqlError("one statement only");
      if (tok.v === "(") {
        depth++;
        fromAt[depth] = false;
        callAt[depth] = prev?.t === "word" && (FUNCTIONS.has(prev.v) || prev.v === "cast");
        expectRelation = false;
      } else if (tok.v === ")") {
        if (depth === 0) throw new CopilotSqlError("a parenthesis isn't opened");
        depth--;
      } else if (tok.v === "," && fromAt[depth]) expectRelation = true;
      continue;
    }
    if (tok.t !== "word" && tok.t !== "qident") continue;
    const name = tok.v.toLowerCase();
    if (name.startsWith("pg_") || name === "information_schema")
      throw new CopilotSqlError(`${name} isn't one of the copilot's views`);
    // Quoted or not: "set_config"(…) is set_config(…).
    if (BANNED.has(name)) throw new CopilotSqlError(`"${name}" isn't allowed`);
    const call = next?.t === "op" && next.v === "(";
    if (expectRelation) {
      expectRelation = false;
      if (tok.t === "word" && name === "lateral") {
        expectRelation = true;
        continue;
      }
      if (call && TABLE_FUNCTIONS.has(name)) continue;
      if (name in COPILOT_VIEWS) views.add(name);
      else if (!ctes.has(name)) throw new CopilotSqlError(`${name} isn't one of the copilot's views`);
      continue;
    }
    if (tok.t === "word" && (name === "from" || name === "join") && !callAt[depth]) {
      fromAt[depth] = true;
      const n = toks[k + 1];
      // FROM ( subquery ) needs no name check here: its own FROM is checked at its depth.
      if (!(n?.t === "op" && n.v === "(")) expectRelation = true;
      continue;
    }
    // These end a FROM list; ON and USING don't: "JOIN b ON …, c" still lists c.
    if (
      tok.t === "word" &&
      [
        "where",
        "group",
        "order",
        "having",
        "limit",
        "offset",
        "union",
        "intersect",
        "except",
        "window",
      ].includes(name)
    ) {
      fromAt[depth] = false;
      continue;
    }
    if (call && !(tok.t === "word" && KEYWORDS.has(name)) && !FUNCTIONS.has(name))
      throw new CopilotSqlError(`the function ${name} isn't allowed`);
  }
  if (depth !== 0) throw new CopilotSqlError("a parenthesis isn't closed");
  if (views.size === 0) throw new CopilotSqlError("the query reads none of the copilot's views");
  return { sql: text, views: [...views].sort() };
}

/** The query with a cap on its rows, as it runs. */
export const capped = (q: CheckedSql, rows: number) =>
  `SELECT * FROM (\n${q.sql}\n) AS copilot_answer LIMIT ${Math.max(1, Math.min(1000, Math.floor(rows)))}`;
