/**
 * The questions the audit copilot answers without a model (plan P9): each one recognizes a question,
 * writes its SQL over the copilot views, and says what the rows show, citing them by number. They run
 * through the same allowlist and read-only role as a model's SQL. With a model, they answer first
 * and the model takes the rest.
 */

export type CopilotRow = Record<string, unknown>;

export interface Summary {
  text: string;
  /** The rows the text cites, by number from 1. */
  citations: number[];
}

export interface CopilotTemplate {
  id: string;
  /** The question as the examples show it. */
  example: string;
  /** What the query needs from the question, or null when the question isn't this one. */
  match(question: string): Record<string, string> | null;
  sql(p: Record<string, string>, now: Date): string;
  summarize(rows: CopilotRow[], p: Record<string, string>): Summary;
}

/** A SQL string literal; the allowlist refuses backslashes, so doubling quotes is all it takes. */
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const day = (v: unknown) => {
  const d = v instanceof Date ? v : new Date(str(v));
  return Number.isNaN(d.getTime()) ? str(v) : d.toISOString().slice(0, 10);
};

/** "A [1], B [2] and 4 more [3]–[6]", citing every row it covers. */
export function listing(rows: CopilotRow[], fmt: (r: CopilotRow) => string, max = 5): Summary {
  const shown = rows.slice(0, max).map((r, i) => `${fmt(r)} [${i + 1}]`);
  const citations = rows.map((_, i) => i + 1);
  if (rows.length <= max) {
    const last = shown.pop();
    return { text: shown.length > 0 ? `${shown.join(", ")} and ${last}` : (last ?? ""), citations };
  }
  const rest = rows.length - max;
  return {
    text: `${shown.join(", ")} and ${rest} more [${max + 1}]${rest > 1 ? `–[${rows.length}]` : ""}`,
    citations,
  };
}

const UNITS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };

/** "in the last 30 days", "this week", "today": the window's length in days, or none. */
export function windowOf(q: string): number | undefined {
  const m = /\b(?:last|past)\s+(\d{1,3})\s+(day|week|month|year)s?\b/.exec(q);
  if (m) return Number(m[1]) * (UNITS[m[2] as string] ?? 1);
  const one = /\b(?:last|past|this)\s+(day|week|month|year)\b/.exec(q);
  if (one) return UNITS[one[1] as string];
  if (/\btoday\b/.test(q)) return 1;
  return undefined;
}

/** The window's condition on a time column, if the question gave one. */
const since = (column: string, p: Record<string, string>, now: Date) =>
  p.days
    ? `${column} >= timestamptz ${lit(new Date(now.getTime() - Number(p.days) * 86_400_000).toISOString())}`
    : "";
const where = (...conds: string[]) => {
  const c = conds.filter(Boolean);
  return c.length > 0 ? `WHERE ${c.join(" AND ")}` : "";
};
const within = (p: Record<string, string>) => (p.days ? ` in the last ${plural(Number(p.days), "day")}` : "");
const withDays = (q: string, extra: Record<string, string> = {}) => {
  const days = windowOf(q);
  return days ? { ...extra, days: String(Math.min(days, 3650)) } : extra;
};

/** A release named in the question: "release Campaign pricing", "of 'Campaign pricing'". */
function releaseName(q: string): string | undefined {
  const quoted = /["“'‘]([^"”'’]{2,80})["”'’]/.exec(q);
  if (quoted?.[1]) return quoted[1].trim();
  const m = /\brelease\s+(?:named\s+|called\s+)?(.{2,80}?)\s*\??$/i.exec(q);
  return m?.[1]?.trim();
}

const norm = (q: string) => q.toLowerCase().replace(/\s+/g, " ").trim();

export const TEMPLATES: CopilotTemplate[] = [
  {
    id: "unsigned-approvals",
    example: "Which approvals weren't signed with a passkey?",
    match: (q) =>
      /approv/.test(q) &&
      /(unsigned|not signed|weren'?t signed|without (a )?(passkey|signature)|no (passkey|signature))/.test(q)
        ? withDays(q)
        : null,
    sql: (p, now) =>
      `SELECT a.release_id, r.name AS release, a.stage_id, a.approver, a.role, a.via, a.at
FROM copilot_approvals a JOIN copilot_releases r ON r.id = a.release_id
${where("a.decision = 'approve' AND NOT a.signed", since("a.at", p, now))}
ORDER BY a.at DESC`,
    summarize: (rows, p) => {
      if (rows.length === 0) return { text: `No approval${within(p)} went unsigned.`, citations: [] };
      const l = listing(
        rows,
        (r) => `${str(r.approver)}'s ${str(r.stage_id)} of ${str(r.release)} via ${str(r.via)}`,
      );
      return {
        text: `${plural(rows.length, "approval")}${within(p)} weren't signed with a passkey: ${l.text}.`,
        citations: l.citations,
      };
    },
  },
  {
    id: "approvals-without-evidence",
    example: "Which QA approvals had no test evidence?",
    match: (q) =>
      /approv|sign.?off/.test(q) && /(no|without|missing|lack\w*) (test )?evidence/.test(q)
        ? withDays(q)
        : null,
    sql: (p, now) =>
      `SELECT a.release_id, r.name AS release, a.stage_id, a.approver, a.role, a.at
FROM copilot_approvals a JOIN copilot_releases r ON r.id = a.release_id
${where("a.decision = 'approve' AND a.role = 'qa' AND NOT a.has_evidence", since("a.at", p, now))}
ORDER BY a.at DESC`,
    summarize: (rows, p) => {
      if (rows.length === 0)
        return { text: `Every QA approval${within(p)} attached test evidence.`, citations: [] };
      const l = listing(rows, (r) => `${str(r.approver)} on ${str(r.release)}`);
      return {
        text: `${plural(rows.length, "QA approval")}${within(p)} had no test evidence: ${l.text}.`,
        citations: l.citations,
      };
    },
  },
  {
    id: "overrides",
    example: "Which overrides happened in the last 30 days, and why?",
    match: (q) => (/(overrid|overrode|bypass|went past)/.test(q) ? withDays(q) : null),
    sql: (p, now) =>
      `SELECT o.release_id, r.name AS release, o.stage_id, o.kind, o.actor_name, o.justification, o.at
FROM copilot_overrides o JOIN copilot_releases r ON r.id = o.release_id
${where(since("o.at", p, now))}
ORDER BY o.at DESC`,
    summarize: (rows, p) => {
      if (rows.length === 0) return { text: `Nobody overrode a gate${within(p)}.`, citations: [] };
      const l = listing(
        rows,
        (r) =>
          `${str(r.actor_name)} past ${str(r.stage_id)} of ${str(r.release)} ("${str(r.justification)}")`,
      );
      return { text: `${plural(rows.length, "override")}${within(p)}: ${l.text}.`, citations: l.citations };
    },
  },
  {
    id: "policy-denials",
    example: "What did the release policy deny, and why?",
    match: (q) =>
      /(polic|control|rule)/.test(q) &&
      /\b(den(y|ied|ies|ials?)|refus\w*|block\w*|reject\w*|stop\w*)\b/.test(q)
        ? withDays(q)
        : null,
    sql: (p, now) =>
      `SELECT d.release_id, r.name AS release, d.point, d.stage_id, d.actor_name,
  (SELECT string_agg(f.value->>'message', '; ') FROM jsonb_array_elements(d.deny) AS f) AS reasons, d.at
FROM copilot_policy_decisions d LEFT JOIN copilot_releases r ON r.id = d.release_id
${where("NOT d.allow", since("d.at", p, now))}
ORDER BY d.at DESC`,
    summarize: (rows, p) => {
      if (rows.length === 0) return { text: `The release policy denied nothing${within(p)}.`, citations: [] };
      const l = listing(
        rows,
        (r) =>
          `${str(r.point)} of ${str(r.stage_id) || "the release"} for ${str(r.actor_name)} on ${str(r.release)}: ${str(r.reasons)}`,
        3,
      );
      return {
        text: `The policy denied ${plural(rows.length, "request")}${within(p)}: ${l.text}.`,
        citations: l.citations,
      };
    },
  },
  {
    id: "self-approvals",
    example: "Did anyone approve a release they created?",
    match: (q) =>
      /approv/.test(q) && /\b(own|themselves|themself|they created|self|separation of duties|sod)\b/.test(q)
        ? withDays(q)
        : null,
    sql: (p, now) =>
      `SELECT a.release_id, r.name AS release, a.stage_id, a.approver, r.created_by_name, a.at
FROM copilot_approvals a JOIN copilot_releases r ON r.id = a.release_id
${where("a.decision = 'approve' AND a.approver = r.created_by_name", since("a.at", p, now))}
ORDER BY a.at DESC`,
    summarize: (rows, p) => {
      if (rows.length === 0)
        return { text: `Nobody approved a release they created${within(p)}.`, citations: [] };
      const l = listing(
        rows,
        (r) => `${str(r.approver)} approved ${str(r.stage_id)} of their own ${str(r.release)}`,
      );
      return {
        text: `${plural(rows.length, "approval")} by the release's creator${within(p)}: ${l.text}.`,
        citations: l.citations,
      };
    },
  },
  {
    id: "rollbacks",
    example: "Which deployments were rolled back?",
    match: (q) => (/(roll(ed)?.?back|revert)/.test(q) ? withDays(q) : null),
    sql: (p, now) =>
      `SELECT d.release_id, r.name AS release, d.system, d.ref, d.deployed_at, d.rolled_back_at
FROM copilot_deployments d JOIN copilot_releases r ON r.id = d.release_id
${where("d.rolled_back_at IS NOT NULL", since("d.rolled_back_at", p, now))}
ORDER BY d.rolled_back_at DESC, d.system, d.ref`,
    summarize: (rows, p) => {
      if (rows.length === 0) return { text: `Nothing was rolled back${within(p)}.`, citations: [] };
      const l = listing(rows, (r) => `${str(r.ref)} in ${str(r.system)} (${str(r.release)})`);
      return {
        text: `${plural(rows.length, "deployment")} rolled back${within(p)}: ${l.text}.`,
        citations: l.citations,
      };
    },
  },
  {
    id: "release-approvers",
    example: "Who approved release Campaign pricing?",
    match: (q) => {
      if (!/\bwho\b.*\bapprov|\bapprov\w*\b.*\bby\b|\bapprovers?\b/.test(q)) return null;
      const name = releaseName(q);
      return name ? { name } : null;
    },
    sql: (p) =>
      `SELECT a.release_id, r.name AS release, a.stage_id, a.decision, a.approver, a.role, a.signed, a.via, a.at
FROM copilot_approvals a JOIN copilot_releases r ON r.id = a.release_id
WHERE strpos(lower(r.name), lower(${lit(p.name ?? "")})) > 0
ORDER BY a.at`,
    summarize: (rows, p) => {
      if (rows.length === 0)
        return { text: `No release named like "${p.name}" has an approval.`, citations: [] };
      const l = listing(
        rows,
        (r) =>
          `${str(r.approver)} (${str(r.role)}) ${str(r.decision) === "approve" ? "approved" : "rejected"} ${str(r.stage_id)}${r.signed === true ? " with a passkey" : ""}`,
        6,
      );
      return { text: `On ${str(rows[0]?.release)}: ${l.text}.`, citations: l.citations };
    },
  },
  {
    id: "release-history",
    example: "What happened to release Campaign pricing?",
    match: (q) => {
      if (!/(what happened|history|timeline|trail|events?)\b/.test(q)) return null;
      const name = releaseName(q);
      return name ? { name } : null;
    },
    sql: (p) =>
      `SELECT l.seq, l.at, l.actor_name, l.action, r.name AS release, l.subject_id AS release_id
FROM copilot_audit_log l JOIN copilot_releases r ON l.subject_type = 'release' AND l.subject_id = r.id::text
WHERE strpos(lower(r.name), lower(${lit(p.name ?? "")})) > 0
ORDER BY l.seq`,
    summarize: (rows, p) => {
      if (rows.length === 0)
        return { text: `The audit log has nothing about a release named like "${p.name}".`, citations: [] };
      const l = listing(
        rows,
        (r) => `${str(r.action)} by ${str(r.actor_name) || "TRiage"} on ${day(r.at)}`,
        6,
      );
      return {
        text: `${str(rows[0]?.release)} has ${plural(rows.length, "audit event")}: ${l.text}.`,
        citations: l.citations,
      };
    },
  },
  {
    id: "blocked-reviews",
    example: "Which changes did the review gate block?",
    match: (q) => (/(review|gate)/.test(q) && /block/.test(q) ? withDays(q) : null),
    sql: (p, now) =>
      `SELECT v.id, v.change, v.system, v.decision, v.risk, v.via, v.at
FROM copilot_reviews v
${where("v.decision = 'BLOCK'", since("v.at", p, now))}
ORDER BY v.at DESC`,
    summarize: (rows, p) => {
      if (rows.length === 0) return { text: `The gate blocked nothing${within(p)}.`, citations: [] };
      const l = listing(rows, (r) => `${str(r.change)} in ${str(r.system)}`);
      return {
        text: `The gate blocked ${plural(rows.length, "review")}${within(p)}: ${l.text}.`,
        citations: l.citations,
      };
    },
  },
  {
    id: "evidence-packs",
    example: "Who built evidence packs, and for which releases?",
    match: (q) => (/evidence (pack|bundle)|auditor bundle/.test(q) ? withDays(q) : null),
    sql: (p, now) =>
      `SELECT l.seq, l.at, l.actor_name, r.name AS release, l.subject_id AS release_id, l.data->>'packHash' AS pack_hash
FROM copilot_audit_log l LEFT JOIN copilot_releases r ON l.subject_id = r.id::text
${where("l.action = 'evidence.packed'", since("l.at", p, now))}
ORDER BY l.seq DESC`,
    summarize: (rows, p) => {
      if (rows.length === 0) return { text: `Nobody built an evidence pack${within(p)}.`, citations: [] };
      const l = listing(rows, (r) => `${str(r.actor_name)} for ${str(r.release)} on ${day(r.at)}`);
      return {
        text: `${plural(rows.length, "evidence pack")}${within(p)}: ${l.text}.`,
        citations: l.citations,
      };
    },
  },
  {
    id: "releases-by-status",
    example: "How many releases are in each status?",
    match: (q) =>
      /how many releases|releases? (by|per|in each) status|status of (the |all )?releases/.test(q)
        ? {}
        : null,
    sql: () =>
      `SELECT r.status, count(*)::int AS releases
FROM copilot_releases r
GROUP BY r.status
ORDER BY releases DESC, r.status`,
    summarize: (rows) => {
      if (rows.length === 0) return { text: "There are no releases yet.", citations: [] };
      const l = listing(rows, (r) => `${str(r.releases)} ${str(r.status)}`, 8);
      return { text: `Releases by status: ${l.text}.`, citations: l.citations };
    },
  },
  {
    id: "recent-activity",
    example: "What happened in the last 7 days?",
    match: (q) =>
      /^(what|who).*(happened|changed|did|activity)/.test(q) && windowOf(q) && !releaseName(q)
        ? withDays(q)
        : null,
    sql: (p, now) =>
      `SELECT l.seq, l.at, l.actor_name, l.action, l.subject_type, l.subject_id
FROM copilot_audit_log l
${where(since("l.at", p, now))}
ORDER BY l.seq DESC`,
    summarize: (rows, p) => {
      if (rows.length === 0) return { text: `Nothing happened${within(p)}.`, citations: [] };
      const l = listing(rows, (r) => `${str(r.action)} by ${str(r.actor_name) || "TRiage"}`, 6);
      return {
        text: `${plural(rows.length, "audit event")}${within(p)}, newest first: ${l.text}.`,
        citations: l.citations,
      };
    },
  },
];

export interface MatchedTemplate {
  template: CopilotTemplate;
  params: Record<string, string>;
}

/** The first template that recognizes the question. */
export function matchTemplate(question: string): MatchedTemplate | undefined {
  const q = norm(question);
  for (const template of TEMPLATES) {
    const params = template.match(q);
    if (params) {
      // The release name keeps its case from the question.
      if (params.name) params.name = releaseName(question.trim()) ?? params.name;
      return { template, params };
    }
  }
  return undefined;
}

/** What any rows show, when no template or model says more: a count, and the rows cited. */
export function plainSummary(rows: CopilotRow[], truncated: boolean): Summary {
  if (rows.length === 0) return { text: "No rows match.", citations: [] };
  if (rows.length === 1) {
    const r = rows[0] as CopilotRow;
    const cols = Object.entries(r)
      .slice(0, 6)
      .map(
        ([k, v]) =>
          `${k} ${typeof v === "object" && v !== null && !(v instanceof Date) ? JSON.stringify(v) : str(v instanceof Date ? v.toISOString() : v)}`,
      );
    return { text: `One row [1]: ${cols.join(", ")}.`, citations: [1] };
  }
  const n = truncated ? `The first ${rows.length}` : `${rows.length}`;
  return {
    text: `${n} rows match [1]–[${rows.length}].`,
    citations: rows.map((_, i) => i + 1),
  };
}
