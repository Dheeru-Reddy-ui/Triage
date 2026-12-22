# ADR-021: Accounts, workspaces and API access

- Status: accepted
- Date: 2026-12-16

## Context

P6 turns the single-user gate into a multi-tenant service: people sign up, form organizations, invite
each other with roles, create API tokens for CI, bring their own model keys, and try a demo without an
account. Data isolation is already decided (ADR-005: row-level security, `SET LOCAL app.workspace_id`).
This ADR records how identity, permissions, tokens, quotas and model keys sit on top of it.

## Decisions

**Auth runs in the API, and the browser sees one origin.** Better Auth is mounted in the Hono API at
`/api/auth`. The web app rewrites `/api/auth/*` and `/v1/*` to the API, so the session cookie
(`triage.session_token`, `Secure` under https) is first-party and no CORS is needed. Server components
call the API directly and forward the visitor's cookies.

**Organizations hold people; workspaces hold data.** A new organization gets one workspace (`Main`, or
`Demo` for a visitor). The workspace is the RLS boundary and carries the plan, the data mode and, for
demos, an expiry. Membership and roles live in Better Auth's member table, with its access control
configured for six roles: admin, release_manager, developer, qa, cab and auditor
(`packages/services/src/access.ts` lists every grant).

**A request has one principal.** It is a session (cookie) or an API token (`Authorization: Bearer
trg_live_…`), never both. The workspace comes from `X-Workspace-Id`, then the `triage_workspace`
cookie, then the active organization. Naming a workspace you aren't a member of is a 403, not a
fallback. In a demo workspace, the persona (header or cookie, Priya by default) sets the role.

**API tokens (D.9).**

- Format: `trg_live_<the workspace id in base32>_<32 random bytes, base64url>`. Only the SHA-256 of
  the token is stored, and the token is shown once, with `Cache-Control: no-store`.
- A token's scopes can't exceed its creator's role when it is made. On every use, its permissions are
  its scopes intersected with the creator's current role, so demoting or removing the creator shrinks
  or ends their tokens.
- Tokens expire after 90 days by default, have their own rate (120 a minute by default), record when
  they were last used (at most one write a minute), and can be revoked. Creation and revocation are
  audited.

**Rate limits.** A sliding window (the current minute plus the previous one, weighted by overlap) per
token, per user (300 a minute) and per client address for requests without credentials (120). The
address is the `X-Forwarded-For` entry appended by the outermost trusted proxy (`TRIAGE_PROXY_HOPS`,
1 for the web app's rewrite). Entries further left are written by the client and are ignored. The API
gives Better Auth the same address in its own header, replacing any copy the client sent, so the
sign-in limits use it too. Anonymous sign-in is limited to 10 an hour per address.

**Plan quotas (B.4).** Free: 3 seats, counting pending invitations, and 20 AI reviews a day per
workspace on the shared key. Team and enterprise: unlimited seats and 100 or 500 shared AI reviews a
day (our numbers; the plan names none). A demo workspace gets 3 live AI runs a day. A review reserves
its slot under a per-workspace advisory lock before calling a model, and gives it back if no live
model call was made. When the allowance is used, the deterministic gate still decides and the review
says why the AI didn't run. Reviews on the workspace's own key don't count.

**Bring your own key (D.9).** Hosted providers only: NVIDIA, Groq, OpenRouter and Z.ai, at their fixed
endpoints. A key is checked with a one-token call, sealed with AES-256-GCM under the workspace's data
key (itself wrapped by the master key), and never returned or logged; the UI shows its last four
characters. A workspace with keys gets its own router, with its own quota tracking and circuit
breakers, cached for five minutes and rebuilt when keys change. Ollama Cloud keys and custom endpoints
are not accepted on a hosted server, because a user-supplied URL would let the server be pointed at
internal addresses. A self-hosted deployment sets `OLLAMA_BASE` instead.

**Data modes (D.7).** New workspaces start in trusted mode (only providers whose terms rule out
training on customer data); demos are public, since they review open-source code. Only an admin can
change the mode, and a demo can't leave public. The router checks the mode before every call, and each
review's audit event records the provider, model, mode and whose key was used.

**Visitor demos.** Better Auth's anonymous sign-in creates the visitor. They get one demo organization,
can't invite anyone, and switch personas freely. Demo workspaces expire after 24 hours. An hourly job in
the API deletes expired demos, organizations left without a workspace, and anonymous users with no
membership after an hour. P8 moves this job to a Temporal schedule.

## Threats and how they are handled

| Threat                                                   | Handling                                                                                                                                                             |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A query forgets its workspace filter                     | RLS, forced, under an app role without `BYPASSRLS`. A test with a forged workspace id returns 0 rows                                                                 |
| A leaked database copy exposes tokens                    | only SHA-256 hashes are stored; the secret half has 256 bits                                                                                                         |
| A token is used beyond its purpose                       | scopes are capped by the creator's role and intersected with it on every use; tests cover a `reviews:read` token creating a review (403) and listing tokens (403)    |
| A token names another workspace                          | the lookup runs inside that workspace's RLS scope and the hash must match: 401                                                                                       |
| Cross-site requests ride a session cookie                | state-changing session requests need an `Origin` in the trusted list and are refused when `Sec-Fetch-Site` is `cross-site`; Better Auth checks origins on its routes |
| A client forges `X-Forwarded-For` to dodge limits        | only the entry the trusted proxy appended counts (test)                                                                                                              |
| A model key leaks                                        | encrypted at rest under a per-workspace data key, never returned, never logged                                                                                       |
| A pasted endpoint points the server at internal services | no custom endpoints: hosted providers have fixed URLs                                                                                                                |
| Visitors burn the shared model quota                     | 3 live runs per demo a day, 10 anonymous sign-ins an hour per address, one demo per visitor, 24-hour expiry                                                          |
| `?next=` sends people to another site                    | only same-site paths are followed                                                                                                                                    |
| A forwarded invitation link is used by someone else      | Better Auth accepts an invitation only for the signed-in user whose email it was sent to                                                                             |

Residual risks:

- Sign-up doesn't require a verified email address. Someone could register another person's address,
  though they'd still need that person's invitation link (a random UUID) to join their organization.
  The address's owner can take the account back with a password reset, which signs out every session.
- Password-reset and invitation links go out by email when `SMTP_URL` is set. Without it the sign-in
  page doesn't offer a reset, and admins copy the invitation link from the members page. Links are
  never logged.
- The rate limiter keeps its windows in the API process. With more than one replica, each enforces its
  own limit; a shared store (Valkey) is needed before scaling out.
- Passkeys and GitHub/Google sign-in are wired and configured, but haven't been exercised against a
  real authenticator or OAuth app.

## Alternatives considered

- Auth in the web app (NextAuth or Better Auth in Next): the CLI, GitHub Action and MCP server would
  need a second auth path into the API. Keeping it in the API gives one place that decides.
- Opaque random tokens without the workspace in them: every lookup would scan all workspaces outside
  RLS. Embedding the workspace id keeps the lookup inside the tenant's scope.
- A per-request user-supplied model endpoint: flexible, but an SSRF vector on a hosted service.
