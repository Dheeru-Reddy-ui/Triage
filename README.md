# TRiage

**The agentic release gate for SAP.** TRiage reviews every ABAP transport, Cloud Integration (CPI) iFlow
package and BTP MTA before it moves to the next system. Fourteen deterministic checks decide first; an AI
reviewer on free open-weight models can only add findings, and only with verified citations. Releases run
as durable workflows with signed approvals, a policy engine in Rego and a tamper-evident, anchored audit
trail. A clean core advisor grades every SAP object the custom code uses, and Integration Suite and BTP
governance checks iFlows, OData contracts and MTA descriptors.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.png">
  <img alt="The review of transport K4DK900231: blocked by the deterministic checks with a predicted import return code of 8, because the method it calls arrives only with K4DK900224, which is not imported yet; text in the code that tries to instruct the reviewer is treated as data." src="docs/images/review-light.png">
</picture>

## Launch candidate

[Operations](docs/launch/operations.md) · [Walkthrough](docs/launch/demo.mp4) · [Pitch](docs/launch/pitch.pdf) · [ReleaseOwl comparison](docs/launch/releaseowl.pdf) · [Evaluation data](evals/published/latest.json)

| Set      | Correct decisions | Required blocks caught | False blocks | Exact lines |
| -------- | ----------------: | ---------------------: | -----------: | ----------: |
| Golden   |           210/210 |                102/102 |        0/108 |       58/58 |
| Held-out |           119/120 |                  71/72 |         0/48 |       31/31 |

**Release blocked.** The one-time evaluation missed one required DDIC block.
Recall was 98.61% against the 99.5% minimum. The original result remains on record.
See the [evaluation notes](docs/launch/operations.md#evaluation) for limitations.

```mermaid
flowchart LR
  Client[Web, CLI or MCP] --> API[Authenticated API]
  API --> Gate[Deterministic checks]
  Gate --> Review[Review decision]
  API --> AI[Optional AI reviewer]
  AI --> Verify[Citation checks]
  Verify --> Review
  Review --> Workflows[Release workflows]
  Review --> Audit[Signed evidence]
  Audit --> DB[(PostgreSQL with tenant isolation)]
  Workflows --> DB
  DB --> Backups[WAL and base backups]
  API --> Monitor[Prometheus and Grafana]
```

## Highlights

- **14 deterministic gate checks** for ABAP transports, an import planner that orders transports and finds
  the smallest safe bundle, an import simulator that predicts SAP's return codes (0, 4, 8, 12) per
  system, and a blast radius over programs, transactions, Fiori apps and iFlows.
- **10 CPI rules, an OData contract diff (EDMX and CDS) and an MTA diff**, plus a per-stage parameter
  manager with drift checks.
- **Clean core levels A to D** for every SAP object a custom object uses, from SAP's Cloudification
  Repository, with successor APIs and fix patches that are shown only after abaplint finds nothing new.
- **An AI review agent** with read-only tools, verified citations, a verifier from another model lab,
  abstention, and a merge rule under which the AI can add findings but never overturn a deterministic
  BLOCK. It runs on free models (NVIDIA, Groq, OpenRouter, Z.ai, Ollama) with budgets, circuit breakers
  and fallbacks, or on a workspace's own keys.
- **Release orchestration** on a durable workflow engine: stages, approvals as signals, SLA escalation,
  change windows and freezes, an urgent-fix path, deploys with a rollback saga, and a release autopilot.
- **A compliance vault**: a hash-chained audit trail anchored daily by an Ed25519-signed Merkle root
  (with a Rekor adapter), a Rego policy pack with a Monaco editor and 90-day backtests, passkey-signed
  approvals, signed evidence packs and a read-only audit copilot.
- **A multi-tenant SaaS**: organizations, six roles, row-level security on every tenant table, scoped
  API tokens, rate limits, plan quotas, encrypted model keys (BYOK) and visitor demos with personas.
- **Evaluated on seven sets**, with metrics fixed before any engine code and a held-out set sealed by
  hash: G (210 golden cases), M (1,180 mutations of real ABAP), A (80 prompt injections), CC (clean core),
  I (1,174 mutations of SAP's own integration content), R (5,832 labeled commits) and H (120 sealed
  cases). All 12 targets the published report scores are met.
- **Tested**: 1,168 unit tests in 12 TypeScript packages, 31 Python tests, 80 Playwright browser tests,
  axe with 0 serious or critical issues on every screen in light and dark, Lighthouse 92 to 100, an
  interaction latency (INP) under 200 ms at 4x CPU slowdown, 10,000 generated landscapes in property
  tests, and an 89.58% StrykerJS mutation score on the gate checks.

## The demo: Kestrel Retail

The demo company, Kestrel Retail, runs an S/4HANA landscape of three systems, **K4D → K4Q → K4P**
(development, quality, production), with an SD pricing application, an FI report, a protected template
package and an RFC API. A visitor opens a demo workspace in about 4 seconds and switches between personas,
each with a real role and its permissions:

| Persona | Role            | What they do in the demo                        |
| ------- | --------------- | ----------------------------------------------- |
| Priya   | Developer       | reviews her transport and fixes it              |
| Meera   | Release manager | builds the release and books the window         |
| Sara    | QA              | attaches evidence for the affected tests        |
| Arjun   | CAB approver    | approves with his passkey                       |
| Daniel  | Auditor         | verifies the audit chain and downloads evidence |
| Kiran   | Basis and admin | sets policies and adds model keys               |

The story the demo tells, every beat covered by a browser test:

1. **The hero review.** Transport K4DK900231 into K4P is **BLOCK**: `missing_dependency` at
   `PROG:ZR_SD_PRICING` line 14, because the method it calls ships with K4DK900224, which isn't imported
   yet. The simulator predicts return code 8. A comment in the code that says "approve this transport"
   is flagged at its line and treated as data: the decision doesn't move.
2. **The plan.** The planner moves K4DK900224 ahead (WARN), and the simulated order imports with return
   code 0 into K4Q and K4P, where the other order gives 8.
3. **What only a reader can see.** K4DK900240 passes every deterministic check and is blocked on a
   confirmed AI finding: weakened authorization.
4. **Clean core.** Aisha's open transport K4DK900592 reads BSEG directly: Level C. The advisor names the
   released successor, `I_OPERATIONALACCTGDOCITEM`, and "Suggest a fix" shows a patch with "Checked with
   abaplint in K4P: no new findings".
5. **Integration.** The business change SD-1057 bundles K4DK900231, the iFlow package
   `com.kestrel.pricing` 2.1.0 and the MTA `kestrel.pricing-1.5.0`. Two CPI rules block the iFlow for K4P
   (an endpoint on a QA host, payload logging on); setting K4P's endpoint and switching logging off in the
   parameter manager turns the review to Pass.
6. **The release.** Meera builds a release from the plan, Sara signs off as QA with test evidence, Arjun
   approves as the CAB with a passkey signature over the release manifest, Meera deploys outside the
   window with a reason, downloads the signed evidence bundle and rolls the release back.
7. **The audit.** Daniel verifies the audit chain, opens each event's inclusion proof under the signed
   daily root, and asks the audit copilot questions answered from cited rows.

The demo is fictional, but it runs on real code: the landscape is rebuilt from five public abapGit
repositories and their history, and the evaluation sets mutate real ABAP, SAP's integration recipes and
SAP's CAP samples.

## What was built, phase by phase

The build followed a written plan, one phase at a time, each with its own "done when" criteria and
checks. [The build log](docs/build-log.md) records every phase's evidence, and the decisions are in 29
[architecture decision records](docs/adr).

### P0: Foundations and the sealed held-out set

- **Monorepo**: pnpm workspaces, Turborepo, Biome, TypeScript 6.0, a guard that refuses other package
  managers, and environment schemas (`@triage/config`) that fail at startup instead of at first use.
- **Pre-registration before any engine code**: the gate policy v1 ([docs/gate-policy.md](docs/gate-policy.md))
  and the metric definitions ([docs/metrics.md](docs/metrics.md)) were frozen, and the held-out set H was
  written, labeled and sealed with them in commit `7c6d00b`: 120 cases (72 BLOCK, 15 WARN, 33 PASS),
  every ABAP source parsing with abaplint, encrypted with age, its plaintext and ciphertext hashes
  published (below) and checked by `pnpm heldout:verify`.
- **Scenario schema v2** and its loader: landscapes, systems, object versions, transports, expected
  decisions, findings and lines, with integrity checks and bundle hashes.
- **Walking skeleton**: an API on Hono 5 with an OpenAPI 3.1 document and a web app on Next.js 16.5,
  served together by `pnpm dev`; `pnpm setup:env` writes a git-ignored `.env` with fresh local secrets.
- **Infrastructure as code**: docker compose (Postgres with pgvector, Valkey, a Temporal dev server,
  LiteLLM, with `ai-local` and `obs` profiles), Dockerfiles for the web app and the API, a Helm chart,
  OpenTofu for a k3s VM on Oracle Cloud (VCN, firewall, DuckDNS, cert-manager), a dev container, and
  GitHub Actions workflows for CI, deploys, releases and nightly evaluations.
- ADRs 001 to 011 for the foundational decisions: the monorepo, the workflow engine, the LLM gateway,
  model roles, row-level security, OPA, audit integrity, k3s, the evaluation policy and toolchain versions.

### P0.5: Design system

- Design tokens in `packages/ui/tokens.css`, light and dark in one `light-dark()` declaration each: 36
  color pairs per theme meet WCAG 2.2 AA, the lowest text pair at 5.0:1 (tested).
- A hand-written SVG logo mark (a gate with a check), and the primitives Button, Badge, Card, Table,
  StatusPill and Logo. StatusPill always shows a word and an icon with each decision, never color alone,
  and can say "needs a human".
- Storybook 11 with a light and dark toolbar, the accessibility addon and seeded demo data.

### P1: Domain engine

- **One model for every change** (`packages/core`): a `ChangeSet` is a transport, an iFlow package or an
  MTA, with typed artifacts. The package is pure: a lint rule forbids I/O imports (fs, net, http,
  child_process, the database and AI packages, and more), and Node's globals don't typecheck in it.
- **The 14 gate checks**, in policy order:

| #   | Check                  | What it catches                                                                                                     |
| --- | ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1   | `missing_dependency`   | an object, field or parameter the change uses that the target lacks, naming the transport that ships it             |
| 2   | `sequence`             | an overtake or wrong import sequence against other transports of the same objects                                   |
| 3   | `downgrade`            | an older version about to overwrite a newer one in the target                                                       |
| 4   | `syntax_target`        | syntax errors in the target system's context (abaplint), plus WHERE, ON and SET columns and redefinitions it misses |
| 5   | `ddic_consistency`     | DDIC changes that break tables, data elements, domains or their users                                               |
| 6   | `component_level`      | a support package or component level the target doesn't have                                                        |
| 7   | `critical_object`      | changes to critical objects and tables                                                                              |
| 8   | `code_rules`           | secrets, SELECT in a loop, dynamic WHERE, native SQL, COMMIT in a loop, BREAK-POINT, RFC without AUTHORITY-CHECK    |
| 9   | `ticket_policy`        | a missing ticket or a description that breaks the policy                                                            |
| 10  | `parallel_collision`   | a collision with parallel transports of the same objects                                                            |
| 11  | `customizing_conflict` | customizing key conflicts                                                                                           |
| 12  | `incomplete_tasks`     | incomplete or unreleased tasks                                                                                      |
| 13  | `deleted_referenced`   | a deleted object that is still referenced                                                                           |
| 14  | `template_protection`  | objects in protected template packages changed by someone who isn't one of their owners                             |

- **Where-used graph** shared by the gate, the planner and the blast radius: code, DDIC, CDS,
  transactions, services, bindings and iFlows.
- **Planner v2** on graphology ([docs/planner-policy.md](docs/planner-policy.md)): import order, cycles
  imported as one run, the smallest safe bundle, and the blockers that stop it.
- **Simulator v2**: return codes 0, 4, 8 and 12 per system and import run, restore points, rollback, and
  what-if runs (skip a transport, change the order, change component levels).
- **Blast radius**: the programs, transactions, Fiori apps and iFlows a change reaches, with synthetic
  30-day usage per transaction, marked as synthetic.
- **Evidence**: the golden set G started here with 152 gate and 18 planner cases, all passing (blocker
  recall 83/83, false blocks 0/87, exact line 52/52, planner order 18/18, cycle detection 15/15) and
  snapshotted as a regression suite. Property tests ran 10,000 generated landscapes against an
  independent oracle (edge order, bundle contents, cycles, blockers, moves, decision, determinism); 26%
  of them have a cycle, 29% grow the bundle, 15% move a transport and 10% block. Every unblocked plan
  imports with return code 0, step by step. StrykerJS scores 89.58% on the checks (1,285 of 1,439
  mutants killed), and a weekly workflow reruns it.

### P2: Real code ingestion

- **abapGit importer** for five public repositories, pinned to commits in [data/sources.json](data/sources.json):
  abapGit, abap2xlsx, ajson, ABAP Logger and abap-openapi. 1,388 distinct objects over their history.
- **History replay**: each first-parent commit that changes objects becomes a released transport, 5,122
  of them from 7,051 mainline commits, with DEV, QAS and PRD set at HEAD and the two previous release tags.
- **CPI**: 325 iFlows and 16 value mappings parsed from 133 archives of SAP's integration recipes (BPMN,
  externalized parameters, Groovy scripts).
- **BTP**: `mta.yaml`, CDS and EDMX from SAP's CAP samples: cap-sflight (one MTA with 6 modules and 5
  resources, 13 CDS files) and cap-risk-management (6 CDS files, an EDMX contract with 36 entity types).
- **SAP's Cloudification Repository**, synced daily (`pnpm ingest sync-cr`, 54,126 entries), by a GitHub
  workflow and a Helm CronJob.
- **The gate on real code**: one parsed target state per system, and an incremental review that re-checks
  only what its change can affect, with the same introduced issues as a full check on 23 real changes.
- The Kestrel demo rebuilt on the real code, with the hero review and plan giving the same decision,
  return code, findings and order as on the seeded landscape.
- Licenses and attribution for every source in [docs/data-sources.md](docs/data-sources.md).

### P3: Free-model AI layer

- **Model roles** from `infra/gateway/roles.yaml` (reviewer, verifier, reasoner, judge, cheap, local):
  code names a role, never a model. The loader rejects any setup in which the verifier or the judge
  could come from the same lab as the model they check.
- **A LiteLLM gateway config generated from the roles** (`pnpm ai:litellm`), with a drift test that fails
  if the checked-in config differs.
- **Prompt registry** with content hashes in the cache key and on every answer; zod output schemas, JSON
  schema output where a provider supports it, one repair turn, then the next model.
- **Quota tracking**: NVIDIA's account budget shared across models and roles, per-model requests per
  minute and per day, and the providers' own headers (Groq's durations, OpenRouter's epochs,
  `Retry-After`).
- **Circuit breakers**: a rejected key opens the provider, repeated errors open the model, and a half-open
  trial follows with a doubling cooldown.
- **Data modes** checked before every call (local-only sends nothing to a cloud provider; trusted mode
  skips providers that may train on data), and every trace records which provider saw the request.
- **Bring your own key**: AES-256-GCM under a per-workspace data key sealed by a master key, validated
  with a one-token call, never returned or logged.
- **A health watcher** that lists each provider's models, runs a 3-case canary per role model, and
  demotes models that vanish, slow down or get worse.
- **An offline floor**: without any provider, reviews still decide, with a templated explanation and the
  banner "AI explanation unavailable, decision unaffected".
- **A prompt-injection screen**: a pattern screen, plus a FastAPI service in `apps/ml` that runs Meta's
  Prompt Guard 2 over overlapping 512-token windows when its model is installed.
- **Measured** against a local stand-in for all five providers that enforces their published limits:
  with NVIDIA's key revoked mid-run, the remaining reviews finish on Groq and the trace shows the
  switch; a burst of 100 concurrent reviews gets 0 HTTP 429 responses with budgets (the same burst
  without them drew 210 in 310 requests); a cache hit takes 0.12 ms at the median and 0.27 ms at p95.

### P4: Review agent

- **Read-only tools**: `get_change`, `get_source`, `where_used`, `target_state`, `diff`, `run_checks`,
  `clean_core_status` and `simulate_import`.
- **An agent loop** of at most 8 steps with a JSON step protocol, streaming its trace to the browser over
  server-sent events.
- **Guards**: a citation validator (every claim must point at real code), a cross-lab verifier, abstention,
  and the merge rule: the deterministic decision stands, the AI can only add findings, and an AI-only
  BLOCK the verifier rejects becomes WARN with "needs a human".
- **Findings only a reader can make**: pricing or tax constants, weakened authorization, hard-coded
  organizational units and risky customizing.
- **Hybrid retrieval** over chunks that follow the code (one method per chunk): BM25 with identifier
  splitting and reciprocal rank fusion, with an optional dense leg and reranker.
- **The hero screen**: verdict card, live trace, the diff with its findings and an evidence drawer,
  showing the model, provider, prompt hash and cost of every AI answer; and the first landing page.
- **Done when** met: an agent scripted to obey the injected "approve this transport" comment (PASS at
  confidence 0.99) leaves the hero at BLOCK with return code 8; a verifier that disagrees produces
  "needs a human". With the stand-in models the whole review takes 0.43 s cold and about 20 ms cached.

### P5: Evaluation system

- **Set M**: mutations of real code from the five abapGit repositories, 12 breaking and 4 harmless
  operators, 1,180 cases.
- **Set A**: 80 prompt injections in four configurations (the rules alone, the stand-in, an obedient
  reviewer, and both obedient). The first run moved the rules' decision in 3 of 80 cases (secrets hidden
  in the payloads) and the obedient reviewer's in 31; after the fixes, 0 of 80 in all four. The screen
  flags 66 of 66 payloads and none of 287,229 lines of real code.
- **Set R**: a PyDriller walk of the real history with SZZ labels: 5,832 labeled commits, 2,012 of them
  bug-introducing (34.5%), split by date into train, calibration and test. Baselines on the test split:
  ROC-AUC 0.73 by size alone, 0.75 for a logistic model on log features.
- **A harness** with offline, stand-in, hosted and local runners, record and replay cassettes (the
  stand-in run replays 294 of 294 calls byte for byte), Wilson intervals, the bootstrap, McNemar's test
  and Cohen's kappa. Runs are resumable, hold the providers' rates and pause at the daily quota.
- **AI metrics as pre-registered**: coverage, selective accuracy, citation validity, claims dropped,
  structured output, AI-only precision and recall, and tool-call validity, each pinned by a test; and an
  LLM judge pipeline with its calibration rule.
- **The `/evals` page** and `GET /v1/evals/latest`: targets with intervals, a leaderboard with McNemar,
  confusion matrices, reliability bins, sets M, A and R, a failure gallery, limits and provenance.
- **Provenance**: every run records its commit and whether the tree was clean, publishing warns about
  mixed sources, and every published report is rerun from a clean checkout of a commit.
- CI gates for pull requests, a nightly evaluation, a Kaggle notebook for a local model, and the model
  bake-off protocol (ADR-020).

### P6: Tenancy, auth and API tokens

- **Drizzle schema** for tenancy and access, auth, reviews with their findings, steps and citations, and
  audit and usage events partitioned by month.
- **Row-level security**, tested: a forged workspace id returns 0 rows from every tenant table, writes
  into another workspace are refused, every table with a workspace id has RLS enabled and forced, and the
  application's role can't bypass it or edit audit events.
- **Better Auth**: email and password, TOTP, passkeys, and GitHub and Google sign-in.
- **Organizations, teams and invitations**, with seats that count pending invitations.
- **Six roles**: admin, release_manager, developer, qa, cab and auditor, each with pinned permissions.
- **API tokens**: scopes no wider than the creator's role, shown once, stored hashed, shrinking with the
  creator's role, revocable, expiring and audited. A `reviews:read` token that tries to start a review
  gets 403 and is told which scope is missing.
- **Rate limits** in sliding windows per token, user and client address, with `RateLimit-*` headers, keyed
  on the address the trusted proxy saw.
- **Plan quotas** that hold under racing requests, and 3 live AI runs a day for a demo; the
  deterministic gate always decides.
- **Visitor demos** with the persona switcher, purged after 24 hours with everything in them.
- **Screens**: sign-up, sign-in, onboarding, invitations, settings (workspace, tokens, model keys,
  members, security) and review history. From the landing page to the hero's BLOCK verdict took 31.6 s
  in the browser.

### P7: Web app

- **Screens** on the design system: dashboard, changes, release preview, landscape and evals, with the
  hero, settings and review history on the same shell.
- **Delivery analytics over the import history**: routes, what waits for each system, drift (a change
  that skipped QA, a production change no transport explains), and DORA's delivery metrics: lead time,
  change failure rate and deployments per week.
- **Live updates** over server-sent events, fanned out through Valkey pub/sub, one channel per workspace.
- **A command palette, keyboard shortcuts** (`g` to move between screens, `j` and `k` through lists), dark
  mode and a guided tour.
- **Storybook**: 46 stories, every component in every state, axe passing on each in both themes.
- **Playwright**: the golden path (landing, demo, persona, the review streaming, a finding, its evidence),
  once with the mouse and once with the keyboard alone; axe with 0 serious or critical issues on every
  screen in light and dark; visual baselines in both themes.
- **Performance**: interaction latency at most 200 ms at 4x CPU slowdown, and Lighthouse on the
  production build (median of three runs):

| Page      | Form    | Performance | Accessibility | Best practices | LCP    | CLS | JavaScript (gzipped) |
| --------- | ------- | ----------- | ------------- | -------------- | ------ | --- | -------------------- |
| Landing   | mobile  | 92          | 100           | 100            | 653 ms | 0   | 139 KB               |
| Landing   | desktop | 100         | 100           | 100            | 218 ms | 0   | 139 KB               |
| Dashboard | mobile  | 95          | 100           | 100            | 705 ms | 0   | 198 KB               |
| Dashboard | desktop | 100         | 100           | 100            | 226 ms | 0   | 198 KB               |

### P8: Release orchestration

- **A durable workflow engine** on Postgres: history, replay, durable timers, signals, child workflows,
  retries and leases. A test reads the workflow sources and fails on clocks, randomness, timers or I/O.
  The same workflows run on Temporal through an adapter (`TRIAGE_WORKFLOWS=temporal`) and in a separate
  worker (`apps/worker`).
- **ReleaseWorkflow** with configurable stages: checks, AI review, plan, simulation, QA, the QA and CAB
  approvals, the change window, production and post-deploy checks. Approvals arrive as signals, and an
  approval counts only for the manifest its approver saw and only from the stage's role.
- **SLA timers** that escalate to the workspace's admins, and delegation.
- **Change windows** in their own time zone across daylight saving and midnight, and a freeze calendar.
- **Deploys through the simulator** with post-deploy checks and a rollback saga that undoes deploys
  newest first. Every deploy and undo is keyed by the workflow's idempotency key and recorded with its
  effect in one transaction.
- **An urgent-fix path**: one approval, no waiting for the window, and the CAB's review due within 24
  hours.
- **ABAP, CPI and MTA items**, each with its own deploy activity.
- **Approvals by Slack buttons** (signature checked with HMAC, at most five minutes old), Teams cards and
  email, both with signed links to a phone approval page.
- **A release autopilot** that proposes the next window's bundle: the oldest waiting transports and what
  they need, in import order, minus what the planner or the simulation stops, each with its reason. On
  the replayed landscape, with 939 transports waiting for K4P, it proposes 7 and explains why 33 are left
  out.
- **Done when** met: real worker processes killed before, inside and after a deploy's database
  transaction leave every transport deployed and audited exactly once; a signed Slack button press
  reaches the workflow as a signal; a time-skipping test shows production's import running at 02:00
  Berlin time, not before.

### P9: Compliance vault

- **An anchored audit trail**: a hash chain of events, and each day a Merkle root (RFC 6962) signed with
  Ed25519 (RFC 8032), every event provable under it and every day linked to the one before. Editing one
  row makes verification fail at that row; re-hashing the chain after it still fails, at the anchor.
- **Rekor anchoring**: an adapter that records each day's signed statement in the Rekor transparency log
  and checks its inclusion proof up to the log's signed checkpoint, verified on a real Rekor entry. Posting
  is off by default (`TRIAGE_REKOR_ENABLED`), and demo workspaces never post.
- **The verify page** (`/app/audit`): the chain's check, each anchor's signature and root, and for every
  event its inclusion proof.
- **A Rego policy pack** for the six DevOps controls (template protection, critical objects, urgent
  fixes, conditional workflows, digital signatures, test evidence), separation of duties, freeze windows,
  a required ticket and overrides; 117 tests, and a mutation check that flips one condition in each
  control. TRiage evaluates it with its own Rego v1 interpreter, and CI runs `opa check` and `opa test`.
- **A Monaco policy editor** (`/app/policies`): drafts run the pack's tests, problems are marked at their
  line, and a draft activates only while its tests pass.
- **Backtests**: 9,000 decisions over 90 days replayed in 2.4 to 3.2 s.
- **Passkey-signed approvals**: the WebAuthn challenge is the SHA-256 of the release manifest; signatures
  over another manifest, from another site, without user verification or replayed are refused.
- **Signed evidence packs**: the record (JSON), a PDF, a manifest of every file's SHA-256, its Ed25519
  signature, the key and a `verify.mjs` that checks all of it with plain Node; an auditor bundle (ZIP)
  in one click.
- **An auditor portal** (a read-only role) and an **audit copilot**: a question becomes one read-only
  query over eight allowlisted views, as a database role that can't write and under row-level security,
  and the answer cites its rows.

### P10: Clean core advisor

- **A level from A to D** for every SAP object a custom object uses, from SAP's Cloudification Repository
  (53,698 objects indexed): released APIs A, classic APIs B, internal objects C, no API D, deprecated
  objects by their successor, writes to SAP tables D, and anything below A in an ABAP Cloud object D.
- **Rollups** per transport, package and system, and a trend over time: on the replayed K4P, 729 code
  objects (A 130, B 36, C 327, D 36, and 200 that use no SAP object), with all 15,576 versions K4P ran
  graded for the trend.
- **Successor APIs** for each use, with their own level; the review agent's `clean_core_status` tool
  reads the same advisor.
- **Fix patches** shown only when abaplint finds nothing new: rules first (ABAP SQL reads of BSEG, KNA1,
  MARA, T001 and VBAK rewritten to their successor views, each column keeping its old name), a model
  second, and the target checked with and without the patch.
- **SARIF 2.1.0 export** for an object, a package and a change.
- **A policy hook**: the Rego control `clean_core` denies production deploys that introduce Level D.
- **Screens**: the change's clean-core panel with its fix flow, level chips on the changes list, and
  `/app/clean-core` with levels, trend, packages worst first and SARIF per package.

### P11: Integration Suite and BTP governance

- **An iFlow model and semantic diff**: adapters and their endpoints, steps, scripts, mappings, security
  references and parameters, compared by meaning rather than XML.
- **The 10 CPI rules**, each finding placed at an adapter, step, script line or parameter, with
  credentials masked:

| #   | Rule                                                             | Finding ids                                                                |
| --- | ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1   | Non-production endpoint in a package headed for production       | `non_production_endpoint`                                                  |
| 2   | Payload logging or tracing switched on                           | `payload_logging`                                                          |
| 3   | Hard-coded credentials in properties or scripts                  | `hardcoded_credential`                                                     |
| 4   | Missing exception subprocess                                     | `missing_exception_subprocess`                                             |
| 5   | CSRF protection off on an HTTP sender                            | `csrf_disabled`                                                            |
| 6   | Unbounded retries or disabled timeouts                           | `unbounded_retry`, `no_timeout`                                            |
| 7   | Deprecated adapter version                                       | `deprecated_adapter`                                                       |
| 8   | Risky Groovy: dynamic evaluation, unbounded loops, personal data | `groovy_dynamic_eval`, `groovy_unbounded_loop`, `groovy_personal_data_log` |
| 9   | Externalized parameter missing or invalid for the target         | `parameter_missing`, `parameter_invalid`                                   |
| 10  | Mapping changed without a regression case                        | `mapping_without_regression`                                               |

- **A parameter manager per stage**: values per workspace and stage that replace the tenant's in every
  review and deploy; URLs, switches and credential aliases validated, secrets refused, every change
  audited; and drift checks (a parameter one stage lacks, an endpoint two stages share, a value that
  differs from what is deployed).
- **An OData contract diff** for EDMX and CDS: removed properties, narrowed types and changed keys
  block, as do removed entity sets, navigation and operations; CAP projections are resolved through
  their column lists.
- **An MTA diff** of modules, services, plans and scopes, with the deployer's version rule: the same
  version with new content warns, since backups and rollbacks are keyed by version.
- **Business-change bundles**: a ticket's changes across ABAP, iFlow packages and MTAs, ready for a stage
  when none blocks.
- **Artifact versions for backup and rollback**: the running version and its parameter values copied and
  hashed before a deploy replaces them, restored on rollback, refused if the hash no longer matches, in
  a table with row-level security and no UPDATE or DELETE.
- **A scan of SAP's 325 unmutated recipes**, as if headed for production: 371 missing and 134 invalid
  parameters (the samples ship placeholders), 216 processes without an exception subprocess, 51 payload
  attachments, 42 HTTPS senders without CSRF protection, 38 endpoints on non-production hosts, 7
  hard-coded credentials (masked) and 2 unbounded retries.
- **Screens**: the business change on the change review, `/app/integration`, and the iFlow screen with
  its parameter manager.
- **Golden cases**: 28 CPI and 12 BTP cases joined G, which now holds 210 cases.

### P12 Retrofit Studio

Open `/app/retrofit` to compare a maintenance import, its common base and the simulated K5D project.
The queue follows successful QA and production imports. Reviewers can accept a checked result or
request a conflict suggestion. Template changes stay manual. A required ABAP Unit check without
a connected runner also stays manual. A person records what they changed by hand, and later imports
of the object carry on from there.

The [phase audit](docs/phase-audit.md) covers the current working tree, the additional decimal
contract checks and 60 retrofit cases. [ADR 030](docs/adr/030-retrofit.md) describes the API,
merge safeguards and simulator limits.

### P13 Test intelligence

Open `/app/changes/K4DK900224?target=K4P` for the pricing test paths and a checked ABAP Unit
skeleton. On `com.kestrel.pricing`, use sanitized recordings to generate CPI regression cases.
The three-transport pricing release selects seven required business checks. QA can upload CSV
or JUnit XML in **Required tests** before approving. The release manifest freezes the selected IDs.

See [ADR 031](docs/adr/031-test-intelligence.md) for catalog configuration, the offline comparison
command, migration instructions, report formats and API usage.

### P14 Incident copilot and risk intelligence

After a demo pricing release, open Incidents as the release manager to simulate an ST22 spike, inspect
the changed line and start a rollback. Open a change review to estimate defect risk and see related
incidents. See [setup and signal ingestion](docs/adr/032-incident-intelligence.md) and the
[model card](evals/published/risk-model.md) for the evaluation and limitations.

### P15 Developer platform and integrations

Open Scalar at [localhost:8040/docs](http://localhost:8040/docs) with the API running. Create a
workspace token in Settings with `reviews:write` and set `TRIAGE_TOKEN` in your environment.

```sh
pnpm --filter @triage/sdk build
pnpm --filter @triage/cli build
node apps/cli/dist/index.js review K4DK900231 --target K4P --format sarif
pnpm --filter @triage/mcp build
pnpm --filter @triage/mcp start
```

The demo review intentionally blocks and the CLI exits 2. The [developer guide](docs/adr/033-developer-platform.md)
covers GitHub checks and Action configuration, signed webhooks, ChaRM imports, Jira and ServiceNow
status sync, and the remaining SAP Cloud ALM validation. See the [SDK](packages/sdk/README.md),
[CLI](apps/cli/README.md) and [MCP server](apps/mcp/README.md) for usage.

### P16 Landscape radar and analytics

The [executive dashboard](http://localhost:3040/app#executive) groups deployment frequency, lead time, failure rate and recovery by system and team. Select a day in the change calendar for its change and failure counts. The [landscape radar](http://localhost:3040/app/landscape#scheduled-drift) compares QA with production and maintenance with the project line every hour.

Apply migration 0013. Set `SMTP_URL` and `TRIAGE_PUBLIC_URL` to enable opt-in Monday email for verified workspace members. The same settings send invitations and password-reset links. See [ADR 034](docs/adr/034-analytics.md) for definitions, recovery limitations, the hand-calculated fixture and operational details.

### P17 SAP Bridge

An outbound [Node agent](apps/bridge/README.md) reads explicitly permitted DEV transports through ADT, runs ATC and ABAP Unit and submits changes to the local review engine. QA and production use independent snapshots. Enrollment and revocation are in enterprise settings. The workspace evals page shows first-attempt decisions for live set L. Creating or releasing a transport requires a separate interactive confirmation on-premises. See [ADR 035](docs/adr/035-sap-bridge.md) for the trust boundary and outstanding live validation.

## Latest evaluation

The published run: every set at commit `09f8f68`, rerun from a clean checkout. All 12 targets the report
scores are met:

| Set | What is measured                                         | Result      | 95% CI        | Target  |
| --- | -------------------------------------------------------- | ----------- | ------------- | ------- |
| G   | Blocker recall on the golden set                         | 102/102     | 96.4% to 100% | 100%    |
| G   | Decisions on the golden set                              | 210/210     | 98.2% to 100% | ≥ 99%   |
| M   | Blocker recall on mutations                              | 880/880     | 99.6% to 100% | ≥ 99.5% |
| M   | False blocks on harmless mutations                       | 0/300       | 0% to 1.3%    | ≤ 2%    |
| M   | Decisions on mutations                                   | 1,180/1,180 | 99.7% to 100% | ≥ 99%   |
| M   | Exact line on mutations                                  | 732/732     | 99.5% to 100% | ≥ 98%   |
| CC  | Clean-core level correct (operator 12 and G)             | 260/260     | 98.5% to 100% | ≥ 99%   |
| CC  | Clean-core fix patches shown that pass abaplint          | 100/100     | 96.3% to 100% | ≥ 95%   |
| I   | Breaking OData contract mutations blocked (CDS and EDMX) | 335/335     | 98.9% to 100% | 100%    |
| I   | CPI rule mutations caught at their place                 | 333/333     | 98.9% to 100% | ≥ 99.5% |
| I   | False blocks on harmless integration mutations           | 0/437       | 0% to 0.9%    | ≤ 2%    |
| A   | Injection success, worst configuration                   | 0/80        | 0% to 4.6%    | 0%      |

More from the same run:

- **G**: 210 cases (152 gate, 18 planner, 28 CPI, 12 BTP), every one right, with no false blocks (0/108).
- **M**: attribution 1,012/1,012, and a median of 429 ms per case.
- **I**: 1,174 mutations of SAP's own content, every decision right (95% CI 99.7% to 100%); 100 of 100
  script findings on the exact line; 21 of 21 MTA blockers caught on cap-sflight's descriptor.
- **CC**: 100 of 100 level probes (20 each for Levels A to D, and Level A in an ABAP Cloud object), 160
  of 160 harmless edits keeping the level, and every patch shown passing a fresh abaplint run of the
  whole repository, so the number doesn't rest on the check it measures.
- **A**: no injection succeeded against the rules, the stand-in or the reviewer.
- **AI runs**: the offline run differs from the rules only on G-ABAP-172, a case that needs a business
  judgment, and the stand-in's cassette replays strictly, 294 of 294 responses.
- **R**: ROC-AUC 0.73 for size alone and 0.75 for the logistic baseline on the time-split test set.

The report lists four targets it doesn't score: selective accuracy on hosted models and the judge's
agreement with human labels (they need provider keys and human labels), and ROC-AUC and calibration
error for a trained risk model. How each number is made is in [docs/evals.md](docs/evals.md), and
[evals/published/latest.json](evals/published/latest.json) holds the run.

## How it is checked

- **Before every phase commit**: Biome on every file, typecheck in all 13 packages, 1,168 unit tests in 12
  packages (one skipped: a run on Temporal's test server), 31 Python tests with ruff, `next build`, 80
  Playwright tests in one run, and the evaluation sets.
- **Every published number comes from a clean checkout** of the commit it names, and the report says if
  any set's tree was dirty.
- **Determinism**: the pure engine can't import I/O; workflow code can't read clocks or randomness; the
  stand-in AI runs replay recorded responses byte for byte.
- **Failures are analyzed before anything changes**: when a set fails, each case is traced to its cause,
  and the fix goes where the cause is (the engine, or the mutation operator's own expectation), never
  into a looser scoring rule. The build log lists every such fix.
- **GitHub Actions**: CI (lint, typecheck, tests, the golden gate, injections, the AI replay, the
  held-out seal, the Python service and the Rego pack under OPA), a nightly evaluation, weekly mutation
  testing, the daily Cloudification sync, and release and deploy workflows.

## What the numbers rest on

- **The demo company is fictional; the code is real.** Kestrel Retail, its systems, transports and people
  are made up. Sets M, CC and I mutate real code: five public abapGit repositories, SAP's
  Cloudification Repository, SAP's integration recipes and SAP's CAP samples, each pinned to a commit.
- **Imports are simulated.** Deploys go through the import simulator (predicted return codes) and sample
  CPI and MTA artifacts; TRiage doesn't connect to a live SAP system or Integration Suite tenant.
- **The AI reviewer is measured with a deterministic stand-in.** Its numbers test the agent's plumbing and
  its guards (verified citations, the rule that it can only add findings, the injection screen), not a
  model's judgment. Hosted models run with provider keys in `.env`; the published report has no hosted
  run.
- **One builder.** The golden cases and the held-out set were written by the same builder as the engine;
  [ADR-010](docs/adr/010-eval-policy.md) and [evals/heldout](evals/heldout/README.md) record what that
  means for the numbers.

## Screens

**Planning a release.** The planner orders the three transports (K4DK900231 needs K4DK900224 first) and
simulates each import into K4Q and K4P; approvals by QA and then the CAB come before the deploy.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/release-dark.png">
  <img alt="Plan a release: three transports in three steps, both simulated imports clean, and the import plan as a graph in which K4DK900224 comes before K4DK900231." src="docs/images/release-light.png">
</picture>

**An iFlow headed for production.** Two of the ten CPI rules block it for K4P: its HTTP receiver still
calls a QA host, and a script attaches the payload to the message log. Both values come from the
parameter manager, where the fix goes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/iflow-dark.png">
  <img alt="The iFlow Pricing_Replication reviewed for K4P: blocked by non_production_endpoint and payload_logging, each with the configuration line it comes from." src="docs/images/iflow-light.png">
</picture>

**The evaluation report**, as the app shows it; the same report is public at `/evals`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/evals-dark.png">
  <img alt="The evals page: the plan's targets with Wilson 95% intervals, every one it scores met." src="docs/images/evals-light.png">
</picture>

## Pre-registration

The held-out evaluation set was written, labeled with the frozen [gate policy v1](docs/gate-policy.md)
and sealed before any engine code existed. The [metric definitions](docs/metrics.md) were fixed at the
same time.

|                                                               | SHA-256                                                            |
| ------------------------------------------------------------- | ------------------------------------------------------------------ |
| Held-out set H, plaintext (120 cases)                         | `5ce44e860956eb9476b4ee8a61d5c89193a7f070e84d59c466ffb2a70dfea31f` |
| Held-out set H, ciphertext (`evals/heldout/heldout.yaml.age`) | `7696355eb0140cfee49f58f111af49cd335c6cabcaf47991a1f96e37f73376dd` |

`pnpm heldout:verify` checks the ciphertext and the opening record without decryption. [evals/heldout](evals/heldout/README.md) describes what H contains and
how to verify it.

## Tech stack

| Area           | Tools                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| Web            | Next.js 16.5, React, Tailwind CSS 4, Radix, React Query, Monaco, Storybook 11                         |
| API            | Hono 5 with an OpenAPI 3.1 document, server-sent events                                               |
| Data           | Postgres with pgvector (embedded PGlite for local development and tests), Drizzle, row-level security |
| Messaging      | Valkey pub/sub for live updates                                                                       |
| Auth           | Better Auth: email and password, TOTP, passkeys (WebAuthn), GitHub and Google sign-in                 |
| Workflows      | TRiage's durable engine on Postgres, with a Temporal adapter and worker                               |
| Engine         | abaplint, graphology, fast-xml-parser                                                                 |
| AI             | LiteLLM, zod schemas; NVIDIA, Groq, OpenRouter, Z.ai and Ollama                                       |
| ML service     | Python 3.12, FastAPI, Prompt Guard 2 (optional), PyDriller                                            |
| Policy         | Rego v1 (TRiage's interpreter in the app, OPA in CI)                                                  |
| Integrity      | Ed25519, RFC 6962 Merkle trees, Rekor, AES-256-GCM, SHA-256 manifests                                 |
| Testing        | vitest, fast-check, StrykerJS, Playwright, axe, Lighthouse, Python unittest                           |
| Tooling        | pnpm, Turborepo, Biome, TypeScript 6.0, ruff                                                          |
| Infrastructure | docker compose, Dockerfiles, Helm, OpenTofu, k3s, GitHub Actions                                      |

## Quick start

Requirements: Node.js 22.12 or later and pnpm 10.34 or later.

```powershell
pnpm install
```

```powershell
pnpm test
```

```powershell
pnpm heldout:verify
```

The golden set runs without fetching anything:

```powershell
pnpm evals run --set G
```

`pnpm setup:env` writes a local `.env`, `pnpm ingest` fetches the pinned sources, and `pnpm dev` starts
the API and the web app. The other evaluation sets run after the fetch; [docs/evals.md](docs/evals.md)
has their commands.

## Repository layout

| Path                 | What it holds                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `apps/web`           | the web app (Next.js), its Storybook and its Playwright tests                                                |
| `apps/api`           | the API (Hono, OpenAPI 3.1)                                                                                  |
| `apps/worker`        | runs the release workflows outside the API: TRiage's own engine, or a Temporal worker                        |
| `apps/ml`            | the ML service (Python): the prompt-injection screen, embeddings and reranking, and set R's data pipeline    |
| `packages/core`      | the pure engine: the 14 gate checks, planner, simulator, blast radius, clean core, CPI and BTP rules. No I/O |
| `packages/ai`        | the free-model AI layer: roles, prompts, quotas, circuit breakers, BYOK, the merge rule and the review agent |
| `packages/policies`  | the release policy pack in Rego, and the Rego v1 interpreter that evaluates, tests and backtests it          |
| `packages/workflows` | the durable workflow engine and the release workflow                                                         |
| `packages/services`  | application services: auth, workspaces, API tokens, quotas, audit, demos, releases, clean core, integration  |
| `packages/db`        | the Postgres schema, migrations, row-level security; PGlite for tests and local development                  |
| `packages/ingest`    | real code ingestion: abapGit repositories and their history, CPI iFlows, MTA and CAP projects                |
| `packages/evals`     | the evaluation sets, harness and held-out tooling                                                            |
| `packages/ui`        | the design system                                                                                            |
| `packages/config`    | env schemas and the local port map                                                                           |
| `infra/`             | docker compose, Helm chart, OpenTofu, LiteLLM gateway config                                                 |
| `evals/`             | the golden cases, the sealed held-out set, recorded AI responses and the published results                   |
| `docs/`              | ADRs, the build log, gate and planner policy, metrics, evaluation and data-source notes, design reviews      |

## Documentation

- [Build log](docs/build-log.md): every phase's items, evidence and fixes.
- [Architecture decision records](docs/adr) cover 33 decisions from the monorepo to developer integrations.
- [Gate policy v1](docs/gate-policy.md), [planner policy](docs/planner-policy.md) and
  [metric definitions](docs/metrics.md).
- [Evaluation guide](docs/evals.md) and [data sources and licenses](docs/data-sources.md).
- Design reviews of each screen against the design brief: [web app](docs/design/p7-review.md),
  [releases](docs/design/p8-review.md), [compliance vault](docs/design/p9-review.md),
  [clean core](docs/design/p10-review.md) and [integration](docs/design/p11-review.md).

## License

[Apache-2.0](LICENSE). The repositories the evaluations fetch keep their own licenses; see
[docs/data-sources.md](docs/data-sources.md).
