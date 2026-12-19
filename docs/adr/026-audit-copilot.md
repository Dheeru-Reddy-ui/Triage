# ADR-026: The audit copilot answers from allowlisted read-only views, with templates first and a model second

- Status: accepted
- Date: 2026-12-18

## Context

Plan P9 asks for an auditor portal with a read-only role, and an audit copilot: "a question becomes
SQL over allowlisted read-only views, with RLS enforced, and the answer cites rows."

Letting a model write SQL against the production database is the risky part. The question is
untrusted, and so are the rows: approval comments and override reasons are text that people typed.
A query could try to write, read another workspace, read tables it shouldn't (tokens, keys,
accounts), run for minutes, or return a confident answer that no row supports. An auditor also needs
an answer they can check, not prose to take on trust.

## Decision

**Eight views, and only their columns.** Migration 0005 creates `copilot_audit_log`,
`copilot_releases`, `copilot_release_items`, `copilot_approvals`, `copilot_deployments`,
`copilot_overrides`, `copilot_policy_decisions` and `copilot_reviews`. They show people by name, not
by email, and show no tokens, keys or passkey assertions: `copilot_approvals` has `signed` and
`has_evidence` instead. They're `security_invoker`, so each
table's row-level security applies to whoever reads them.

**A database role that can only read.** `triage_copilot` is `NOLOGIN NOBYPASSRLS` and granted to the
app's role. `withCopilot` runs each question in a read-only transaction: it sets the workspace for
RLS, sets `statement_timeout` (5 seconds), then `SET LOCAL ROLE triage_copilot`. The role may read
the eight views and the eight tables under them (a `security_invoker` view needs that), and nothing
else. `packages/db/test/rls.test.ts` checks that it sees its own workspace's rows and none of
another's, that tokens, keys and workspaces are refused, and that writes fail even on the tables it
reads.

**A checker before the database** (`packages/services/src/copilot/sql.ts`). `checkCopilotSql` takes
one `SELECT` or `WITH` of at most 4,000 characters. Its tokenizer refuses comments, dollar quotes,
backslashes and any character it doesn't know. Relations must be the eight views or the query's own
CTEs, so `pg_*`, `information_schema` and the tables under the views are refused. Function calls
must come from a list of about 50 (aggregates, string, date, JSON accessors and window functions).
Words such as `insert`, `set_config`, `current_setting`, `into`, `returning` and `copy` are refused
anywhere, quoted or not. The role is what enforces read-only access; the checker keeps a query to
the views' columns, and gives a model a precise reason to retry with.

**Templates first.** Twelve question templates (`templates.ts`) answer the questions auditors ask
most: unsigned approvals, QA approvals without test evidence, overrides and why, policy denials,
self-approvals, rollbacks, who approved a release, what happened to a release, blocked reviews,
evidence packs, releases by status, and recent activity, each within a window ("in the last 30
days") when the question gives one. Their SQL is fixed, with literals escaped and the result passed
through the same checker. Their answers are written by code, with citations. They use no model and no
AI quota, and give the same answer every time. The screen's example questions are these templates.

**A model for the rest.** The `copilot-sql` prompt (reasoner role, temperature 0) is given the views
and their columns, the functions it may call, today's date and the question. It returns a query with
a one-line explanation, or a refusal with a reason. A query the checker or the database refuses goes
back once with the reason; a second failure, or a refusal, ends in a refusal. The query runs
wrapped in `SELECT * FROM (…) AS copilot_answer LIMIT 201`, so the result is capped at 200 rows and
the copilot knows when it was cut. The `copilot-answer` prompt (cheap role) then writes the answer
from the first 50 rows, citing them as `[n]`. If it cites a row that doesn't exist, or cites none
while there are rows, TRiage drops its text and says "N rows match [1]–[N]." So every citation in
an answer points at a row the auditor sees beside it.

**Quotas.** A question for the model uses the workspace's own key if it has one, or one of the
workspace's shared AI runs for the day. Template questions use neither. When the day's runs are
used, the copilot says so and points to the examples.

**Every question is audited.** `copilot.asked` records the question, the template or model, the
SQL, the views, the row count and whether the result was cut; `copilot.refused` records the reason
and any refused SQL. The audit log is itself one of the views, so an auditor can ask about the
copilot's own use.

**Access.** `audit:read`: auditors (read-only), release managers, the CAB and admins, and API tokens
with that scope. The auditor portal is `/app/audit`: verification, the copilot, the events with
their proofs, the daily anchors and the public keys.

## Consequences

- An auditor's answer comes from the records the trail anchors, under the same RLS as the rest of
  the app, and can't change them.
- A model can still write a query that answers a different question. The screen shows the SQL it
  ran, its explanation and the rows, and the answer can only cite rows: the reader checks rows, not
  prose.
- Rows reach the summarising model as data. A row's text that tries to instruct it can at most
  change the prose, which still has to cite rows that exist.
- Without model keys (and with the stand-in), only the templates and a few keyword queries answer.
- The views are a contract with the schema. `copilot.test.ts` runs every template against seeded
  data in two workspaces, so a migration that breaks a view fails a test.
- If the checker were bypassed, the role could still read the eight tables' other columns (for
  example a policy decision's full input) in its own workspace. Column grants could close that; they
  aren't worth it while those columns hold nothing the workspace's auditors may not see.
