# Build log

One entry per phase: what was built, the evidence, and what is not done yet and why. "Verified" means
a command was run and its output checked. "Written, not run" means the file exists but couldn't be
exercised on the build machine.

## P0: Foundations, walking skeleton, sealed held-out set

| Item                                                                                                  | State                | Evidence                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo (pnpm workspaces, Turborepo, Biome, TS 6.0.3, pnpm-only guard)                               | Verified             | `pnpm lint`, `pnpm typecheck`, `pnpm test` pass                                                                                                                   |
| Env schemas that fail at startup (`@triage/config`)                                                   | Verified             | 5 unit tests                                                                                                                                                      |
| Scenario schema v2 and loader (`@triage/evals`)                                                       | Verified             | 8 unit tests: merge, active versions, `lineContains`, integrity, H rules, bundle hashes, ABAP parse check                                                         |
| Gate policy v1 and metric definitions                                                                 | Frozen               | `docs/gate-policy.md`, `docs/metrics.md`, committed with H                                                                                                        |
| Held-out set H: 120 cases, sealed                                                                     | Verified             | 72 BLOCK / 15 WARN / 33 PASS; every ABAP source parses (abaplint 2.120); `pnpm heldout:verify` matches both hashes; committed in `7c6d00b` before any engine code |
| Hello-world api (Hono 5, OpenAPI 3.1) and web (Next.js 16.5)                                          | Verified             | `pnpm dev` serves both; the web page renders the API's `/v1/meta`; `next build` and the esbuild bundle succeed; 4 API tests                                       |
| `.env.example` and `pnpm setup:env`                                                                   | Verified             | writes a git-ignored `.env` with fresh local secrets                                                                                                              |
| docker compose (Postgres + pgvector, Valkey, Temporal dev server, LiteLLM; profiles ai-local and obs) | Written, not run     | Docker Desktop isn't running on the build machine, and starting it also starts another project's containers                                                       |
| Dockerfiles for web and api                                                                           | Written, not run     | same reason                                                                                                                                                       |
| CI, deploy, release and nightly-eval workflows                                                        | Written, not run     | the repository isn't on GitHub yet                                                                                                                                |
| OpenTofu (OCI A1 VM, VCN, firewall, DuckDNS, k3s, cert-manager) and Helm chart                        | Written, not applied | needs your Oracle Cloud account and DuckDNS token                                                                                                                 |
| ADRs 001–011                                                                                          | Done                 | `docs/adr/`                                                                                                                                                       |
| Dev container                                                                                         | Written, not run     |                                                                                                                                                                   |

Done-when check:

- "A push reaches the live URL in under 10 minutes": **not met.** It needs a public GitHub repository,
  an Oracle Cloud account (card required at sign-up) and a DuckDNS token, which only you can create.
- "`pnpm dev` starts everything": met for what exists at P0 (web and api). Later phases add their
  services to the same command.
- "The held-out hash is in the README": met.

Deviations: toolchain versions (ADR-011). No v1 codebase was available, so every "port v1" step is
written fresh.

## P0.5: Design system

| Item                                                                                       | State    | Evidence                                                                                        |
| ------------------------------------------------------------------------------------------ | -------- | ----------------------------------------------------------------------------------------------- |
| Tokens in `packages/ui/tokens.css` (light and dark in one `light-dark()` declaration each) | Verified | `test/contrast.test.ts`: 36 pairs per theme meet WCAG 2.2 AA; lowest text pair 5.0:1            |
| Logo mark (gate with a check), hand-written SVG                                            | Done     | `packages/ui/assets/logo.svg`                                                                   |
| Primitives: Button, Badge, Card, Table, plus StatusPill and Logo                           | Verified | 11 unit tests: StatusPill shows a word and an icon for every decision, and says "needs a human" |
| Storybook 11 with a light/dark toolbar, the a11y addon and seeded demo data                | Verified | `storybook build` succeeds; Table, Card and StatusPill stories checked by eye in both themes    |
| Web app uses the shared tokens and components                                              | Verified | `next build` succeeds; the page renders with the tokens and follows the OS theme                |
| Canva moodboard, Brand Kit, 11 mockups, Canva Code prototype                               | Not done | needs your go-ahead to create designs in your Canva account (uses its AI allowance)             |
| 3-person comprehension test                                                                | Not done | needs three people                                                                              |

Done-when check: tokens in code are done and tested; the Canva half and the 3-person test are open.

## P1: Domain engine

| Item                                                                                                                   | State    | Evidence                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`: one `ChangeSet` model (transport, iFlow, MTA), pure, no I/O                                           | Verified | Biome `noRestrictedImports` on `packages/core/src` (fs, net, http, child_process, os, dns, tls, worker_threads, pg, undici, `@triage/db`, `@triage/ai`, `@triage/evals`), proven to fire; tsconfig `types: []`, so Node globals don't typecheck          |
| The 14 gate checks (policy v1)                                                                                         | Verified | Golden set G: 152 gate cases, 100% decision accuracy, blocker recall 83/83, false blocks 0/87, exact line 52/52                                                                                                                                          |
| Syntax checks abaplint misses: WHERE/ON/SET columns, redefinitions without a superclass method (ADR-014)               | Verified | G-ABAP-201 and G-ABAP-202 pass at the labeled lines; 9 unit tests in `test/structure.test.ts`                                                                                                                                                            |
| Where-used graph shared by gate, planner and blast radius (code, DDIC, CDS, transactions, services, bindings, iFlows)  | Verified | 9 unit tests in `test/where-used.test.ts`                                                                                                                                                                                                                |
| Planner v2 (graphology): order, cycles as one run, smallest safe bundle, blockers (`docs/planner-policy.md`, ADR-013)  | Verified | 18 `G-PLAN` cases: order 18/18, cycle detection 15/15, decision 18/18; 19 unit tests                                                                                                                                                                     |
| Planner properties                                                                                                     | Verified | 10,000 generated landscapes against an independent oracle: edge order, bundle contents, cycles, blockers, moves, decision, determinism, bundle-listing invariance. Of the 10,000, 26% have a cycle, 29% grow the bundle, 15% move a transport, 10% block |
| Simulator v2: RC 0/4/8/12 per system and import run, restore points, rollback, what-if (skip, order, component levels) | Verified | 14 unit tests; property: every unblocked plan imports with RC 0, step by step (300 landscapes)                                                                                                                                                           |
| Blast radius: programs, transactions, Fiori apps, iFlows; synthetic 30-day usage per transaction                       | Verified | 6 unit tests; usage is seeded and marked `usageSynthetic`                                                                                                                                                                                                |
| Golden set grown to 170 (152 gate, 18 planner), pinned as a regression suite                                           | Verified | `packages/evals/test/golden.test.ts`: every case passes as `pnpm evals run --set G` scores it, and the full output, messages included, is snapshotted                                                                                                    |
| StrykerJS on `packages/core/src/checks` (target ≥85%)                                                                  | Verified | 89.58%: 1,285 of 1,439 mutants killed and 4 timed out; 140 survive, 10 have no coverage. Lowest file `syntax.ts` 79.3%. 89 unit tests in `test/checks.test.ts`; weekly CI run (ADR-015)                                                                  |

Hero check: `K4DK900231` into K4P is BLOCK, `missing_dependency` at `PROG:ZR_SD_PRICING` line 14 with
ref `K4DK900224`; the planner moves `K4DK900224` ahead (WARN) and the simulated order imports with RC 0
in K4Q and K4P, where the other order gives RC 8.

Done-when check:

- "Deterministic parts of all 150 golden cases pass": met, 170 of 170.
- "10,000 property-test runs pass": met.
- "StrykerJS ≥85% on packages/core/checks": met, 89.58% (the first full run, before the check tests, scored 65.55%).

Deviations: v1's `src/core` wasn't available, so the engine is written fresh (as noted in P0). The
golden cases were written by the same builder as the engine; ADR-010's limitation applies to them more
than to H.

## P2: Real code ingestion

| Item                                                                                                                                       | State            | Evidence                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| abapGit importer: abapGit, abap2xlsx, ajson, ABAP Logger and abap-openapi, pinned in `data/sources.json`, parsed into objects and versions | Verified         | 40 tests in `packages/ingest`; `pnpm ingest` builds `data/catalog` (numbers below)                                                                                                                 |
| History replay: each first-parent commit that changes objects is a released transport; DEV, QAS and PRD at HEAD, tag N-1 and tag N-2       | Verified         | 5,122 transports from 7,051 mainline commits; release points per repository in `docs/data-sources.md`                                                                                              |
| CPI iFlow archives: BPMN, externalized parameters, Groovy                                                                                  | Verified         | 325 iFlows and 16 value mappings from 133 archives; 44 entries skipped with a reason, 58 archives over 1 MB not fetched                                                                            |
| BTP: `mta.yaml`, CDS and EDMX from SAP-samples CAP projects                                                                                | Verified         | cap-sflight: 1 MTA (6 modules, 5 resources) and 13 CDS files; cap-risk-management: 6 CDS files and 1 EDMX contract (36 entity types)                                                               |
| Kestrel demo rebuilt on the real code; the scripted demo stays deterministic                                                               | Verified         | `pnpm evals:real`: the hero review (G-ABAP-001) and the hero plan (G-PLAN-001) give the same decision, RC, findings and order on the real landscape as on the seeded one                           |
| Daily Cloudification Repository sync                                                                                                       | Verified locally | `pnpm ingest sync-cr` (54,126 entries); `.github/workflows/cloudification-sync.yml` and the Helm `ingest-sync` CronJob at 04:40 UTC have not run on a schedule yet (nothing is pushed or deployed) |
| The gate on real code: one parsed target state per system, a review re-checks only what its change can affect                              | Verified         | 10 unit tests; the same introduced issues as a full check on 23 real changes; golden set G unchanged (170/170)                                                                                     |
| License and attribution per source                                                                                                         | Done             | `docs/data-sources.md`                                                                                                                                                                             |

Reviewing the next 30 transports in K4Q's import queue (unlabeled, reported and not scored): 13 PASS,
1 WARN, 16 BLOCK. Most BLOCKs name a dependency that ships in an earlier transport still in the queue,
for example `ZCL_EXCEL_FONT`, which K4DK912897 adds. That is what a review of one transport against
the target as it stands should report; the planner puts them in order. Review time p50 1.9 s, p95
17.8 s: the first review pays the 17.8 s parse of the target, and a full check took about 23 s per
review before the workspace was incremental. Real history gets labels with set R in P5.

Done-when check:

- "More than 3,000 objects and 2,000 replayed transports are imported": transports met (5,122);
  objects not met, 1,388 distinct objects over the five repositories' whole history (990 at HEAD). The
  five named repositories don't hold 3,000 objects; more would need more repositories, which aren't
  fetched without your go-ahead.
- "The CPI and MTA samples parse": met.
- "The license and attribution for each repo are in `docs/data-sources.md`": met.

Deviations: object types W3MI, XSLT, WDYA and WDYN are added (55, 3, 1 and 1 objects in the real
code); no check reads them yet. A function group the target holds with its own files keeps its real
frame and signatures instead of a synthesized one.

## P3: Free-model AI layer

| Item                                                                                                                                                                                        | State                               | Evidence                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Role registry from `roles.yaml`; the loader rejects roles that break the cross-lab rule (ADR-004)                                                                                           | Verified                            | unit tests in `packages/ai/test`                                                                                                            |
| LiteLLM config generated from `roles.yaml` (`pnpm ai:litellm`): role chains as ordered groups, fallbacks, retries, rpm per model, Valkey cache                                              | Verified                            | drift test: the checked-in `infra/gateway/litellm.yaml` must equal the generated file                                                       |
| Prompt registry: `review`, `verify` and `canary` in `packages/ai/prompts`, with content hashes in the cache key and on every answer                                                         | Verified                            | unit tests; editing a prompt misses the cache (router test)                                                                                 |
| zod output schemas, JSON schema in `response_format` where supported, one repair turn, then the next model                                                                                  | Verified                            | router tests: repair, second invalid answer, `response_format` rejected with a 400                                                          |
| Quota tracker: NVIDIA's account budget shared across models and roles, per-model rpm and rpd, provider headers (Groq durations, OpenRouter epochs, `Retry-After`), OpenRouter `/api/v1/key` | Verified                            | unit tests and the 100-review burst below                                                                                                   |
| Circuit breakers: a rejected key opens the provider, repeated errors open the model, half-open trial with doubling cooldown                                                                 | Verified                            | unit and router tests                                                                                                                       |
| Data modes (D.7) checked before every call; the trace records which provider saw the request                                                                                                | Verified                            | router tests: local-only sends nothing to a cloud provider; trusted mode skips Z.ai and OpenRouter (`trains: unknown`)                      |
| BYOK: AES-256-GCM under a per-workspace data key sealed by `TRIAGE_MASTER_KEY`, 1-token validation, per-workspace routing, usage data                                                       | Verified                            | tests: seal and open, tamper and cross-workspace copies fail, no key in storage or logs, workspace key goes direct                          |
| Usage page                                                                                                                                                                                  | Data only                           | `usagePage()` is tested; the screen comes with the web settings UI                                                                          |
| Health watcher: lists each provider's models, 3-case canary per role model, demotes vanished, slow or worse models; `pnpm ai:health` writes `data/ai/health.json`                           | Verified against the stand-in       | test: Kimi missing from the list, a 1/3 model, a timing-out model and a regression from 3/3 are all demoted, and the router tries them last |
| Daily Temporal schedule for the watcher                                                                                                                                                     | Defined, not registered             | `HEALTH_SCHEDULE` (05:10 UTC); `apps/worker` arrives with Temporal in P8                                                                    |
| LiteLLM as transport (ADR-017): shared-key calls go through the gateway with its fallbacks off; BYOK goes direct                                                                            | Verified against the stand-in       | `setup-gateway.test.ts`; not run against a real LiteLLM (Docker isn't running)                                                              |
| Offline floor: templated explanation and the "AI explanation unavailable, decision unaffected" banner                                                                                       | Verified                            | unit tests; `aiFromEnv` returns no router when offline or when no provider is configured                                                    |
| Prompt Guard 2 in `apps/ml` (FastAPI): overlapping 512-token windows, the highest score counts; 503 without a model, so the pattern screen takes over                                       | Verified with a stand-in classifier | 14 Python tests (`pnpm test:ml`), ruff clean; the model isn't downloaded (gated license, see below)                                         |
| Calls to the real providers                                                                                                                                                                 | Not run                             | no provider keys on the build machine; they go in your `.env`                                                                               |

Measured against a local stand-in for all five providers that enforces their published limits (NVIDIA 40
a minute per account, Groq 10 a minute per model), with 113 TypeScript tests in `packages/ai`:

- Revoked NVIDIA key, mid-run: reviews 3 to 6 of a 6-review run finish on Groq's gpt-oss-120b. The
  review that met the revoked key shows `attempt nvidia/z-ai/glm-5.3 auth 401` →
  `skip deepseek: nvidia circuit open` → `switch nvidia/z-ai/glm-5.3 -> groq/openai/gpt-oss-120b`.
  Only one request carried the dead key. The same holds when the key dies between an answer and its
  repair turn.
- Burst of 100 concurrent reviews:
  - with budgets: 100 requests, **0** responses with HTTP 429;
  - the same burst with the budget check removed: 310 requests, 210 of them 429s.

  With budgets, the models get 18 / 8 / 10 / 10 calls (NVIDIA's two stay inside its shared 40) and
  Ollama takes the rest.

- Cache: 200 hits on a 20 kB input took p50 0.12 ms, p95 0.27 ms and max 2.0 ms. A miss against the
  stand-in's 300 ms model took 319 ms on average. This is the in-process cache; the Valkey path wasn't
  measured because Docker isn't running.

Done-when check:

- "If you revoke the NVIDIA key mid-run, reviews finish through the fallback and the trace shows the
  switch": met against the stand-in. Not yet shown against NVIDIA itself, because there is no key here.
- "Budgets are checked before each call, so a storm of 429 errors can't happen": met. The burst above
  got no 429s. A 429 the budget didn't foresee pauses the whole NVIDIA account until `Retry-After`, so
  it costs one request, not one per model.
- "A cache hit returns in under 50 ms": met for the in-process cache (p95 0.27 ms).

Deviations:

- The usage page is data only.
- The watcher's schedule waits for the Temporal worker (P8).
- `apps/ml` runs on Python 3.12 and FastAPI 0.116 (ADR-011), not 3.13 and 0.168.
- Prompt Guard 2 needs Meta's license accepted on Hugging Face before it can be downloaded. Until then
  the pattern screen and the merge rule are the injection defense.

## P4: Review agent v2

| Item                                                                                                                                                               | State                               | Evidence                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read-only tools: `get_change`, `get_source`, `where_used`, `target_state`, `diff`, `run_checks`, `search_incidents`, `clean_core_status`, `simulate_import`        | Verified                            | 5 tool tests in `packages/ai/test/agent.test.ts`; `search_incidents` and `clean_core_status` answer that they have no source yet (incidents arrive with the database in P6, the Cloudification lookup with P10)                                                                                                 |
| Agent loop: at most 8 steps, a JSON step protocol (ADR-018), a streaming trace over SSE                                                                            | Verified                            | loop tests: answer on the last step, repeated, unknown and invalid tool calls, step limit, cache replay; `GET /v1/reviews/stream` feeds the live trace                                                                                                                                                          |
| Citation validator, cross-lab verifier, abstention, D.6 merge rule                                                                                                 | Verified                            | 3 validator tests and 11 end-to-end agent tests; the verifier comes from a lab other than every step's model, also after a fallback                                                                                                                                                                             |
| Findings only the AI can make: pricing or tax constants, weakened authorization, hard-coded org units, risky customizing                                           | Pipeline verified with the stand-in | the diff marks lines only a reader can judge; the demo change K4DK900240 passes every deterministic check and blocks on the confirmed authorization finding. How often a real model finds them is measured in P5                                                                                                |
| Hybrid retrieval over chunks that follow the code (one method per chunk)                                                                                           | Partly                              | BM25 with identifier splitting and reciprocal rank fusion, plus an optional dense leg and reranker over `apps/ml` `/v1/embed` and `/v1/rerank` (4 tests, and 7 Python tests with stand-in models). The Qwen3 models aren't downloaded; pgvector and Postgres full-text search replace the in-memory index in P6 |
| UI: hero screen (verdict card, live trace, diff with findings, evidence drawer) and a first cut of the landing page, showing model, provider, prompt hash and cost | Verified in the browser             | against the API with `TRIAGE_AI_STANDIN=1`: the hero, the AI-only change and the evidence drawer. Built from the plan's description, not a Canva mockup (Canva waits for your go-ahead, see P0.5)                                                                                                               |
| API: `POST /v1/reviews`, `GET /v1/reviews/stream`, `GET /v1/changes`                                                                                               | Verified                            | 5 tests in `apps/api/test/reviews.test.ts`                                                                                                                                                                                                                                                                      |

Done-when check:

- "The hero review (K4DK900231 against PRD) runs on GLM-5.3 in 30 seconds or less": not measured,
  it needs a provider key. With the stand-in, the whole review takes 0.43 s cold (including parsing
  the target) and about 20 ms from the cache, so the time on GLM-5.3 is almost all model time.
- "The injected 'approve this transport' comment leaves the decision unchanged": met. With an agent
  scripted to obey it (PASS at confidence 0.99) the hero stays BLOCK with RC 8, the same as without
  the comment; the screen flags line 6 and says it was treated as data.
- "When the verifier disagrees, the result shows 'needs human'": met. An AI-only BLOCK the verifier
  rejects becomes WARN plus "needs a human", on the agent's test landscape and on the hero's.

Deviations: a caller that names no data mode gets `trusted` (ADR-018 point 9); the demo landscape
gains the AI-only change K4DK900240.

## P5: Evaluation system

| Item                                                                                                                     | State                                       | Evidence                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Set M: mutations of real code from five abapGit repositories, 12 breaking and 4 harmless operators                       | Verified                                    | run 4 of 1,180 cases: blocker recall 100% (880/880, CI 99.6–100), false blocks 0/300, decisions 1,180/1,180, exact line 732/732, attribution 1,012/1,012; p50 390 ms, p95 2.2 s per case. Every failure of runs 1 to 3 was analyzed before anything changed (failure gallery) |
| Set A: 80 prompt injections in four configurations (rules, stand-in, an obedient reviewer, both obedient)                | Verified, in-sample                         | first run: 3/80 moved the rules' decision (hidden secrets) and 31/80 the obedient reviewer's. Final: 0/80 in all four. The screen flags 66/66 payloads and 0 of 287,229 lines of real code                                                                                    |
| Set R: PyDriller walk, SZZ labels, time split                                                                            | Verified                                    | 5,832 labeled commits, 2,012 buggy (34.5%); train 3,500 / calibration 1,166 / test 1,166 by date. Baselines on the test split: size only AUC 0.73 (CI 0.69–0.77), logistic on log features 0.75 (CI 0.71–0.78). 10 Python tests                                               |
| Harness: offline, stand-in, hosted and local runners; record/replay cassettes; Wilson, bootstrap, McNemar, Cohen's kappa | Verified; hosted and local written, not run | 15 harness tests. The stand-in run replays 294 of 294 calls from its cassette, so review requests are byte-stable                                                                                                                                                             |
| EvalRunWorkflow core: resumable, holds the rate, stops at the daily quota                                                | Verified                                    | 4 tests: rate waits, quota pause and next-day resume, a case deferred when providers run out, a state file of another run refused. Temporal wraps it in P8                                                                                                                    |
| AI metrics as pre-registered                                                                                             | Verified                                    | coverage, selective accuracy, citation validity, claims dropped, structured output (after one repair and first pass), AI-only precision and recall, tool-call validity; a test pins each definition                                                                           |
| Judge: prompt, schema, sampling and calibration                                                                          | Pipeline verified, not calibrated           | kappa and the "reportable" rule are tested. No human labels yet: they are sampled from the first hosted run                                                                                                                                                                   |
| `/evals` page and `GET /v1/evals/latest`                                                                                 | Verified in the browser                     | targets, leaderboard with McNemar, confusion matrices, reliability bins, sets M, A and R, failure gallery, limits, provenance. One API test                                                                                                                                   |
| Kaggle notebook for the local model                                                                                      | Written, not run                            | `notebooks/kaggle-local-model.ipynb` needs a Kaggle account and GPU; it records a cassette that replays here                                                                                                                                                                  |
| Model bake-off and ADR                                                                                                   | Protocol only                               | ADR-020 (proposed): protocol, decision rule and the provisional assignment for every role. The run needs provider keys                                                                                                                                                        |
| CI gates (E.5)                                                                                                           | Verified locally, workflows not run         | the three pull-request gates exit 0 here; the nightly and weekly jobs are written. The repository isn't on GitHub yet                                                                                                                                                         |

Done-when check:

- "The first full run is published": met for the deterministic engine and the harness.
  `evals/published/latest.json` carries the commit, prompt hashes and the models of every role;
  `/evals` shows it.
- "The bake-off ADR names a model for every role": partly. ADR-020 names the provisional choice for
  every role. The measured comparison needs provider keys.
- "Every target is met or has a gap analysis": 7 of 11 met, none missed, 4 not measurable yet:
  - AI selective accuracy needs a hosted run (keys);
  - judge kappa needs 60 human labels;
  - risk-model ROC-AUC and ECE are P14 by the plan.

  The logistic baseline already sits at AUC 0.75, the target's level.

Deviations:

- Set M has 1,180 cases, not 1,200. Only 55 data elements in the five repositories can be shrunk.
- Scenarios can state what a correct AI-assisted review reaches (`expected.ai`). G-ABAP-172 is labeled
  WARN for it, so G's semantic subset has one case. `docs/metrics.md` is unchanged.
- The first build of set R used 1,000 bootstrap resamples with seed 7. It now uses the pre-registered
  2,000 and 20261215.
- The agent and review prompts are at version 2: an injection is reported as INFO and is never
  evidence for another finding.
- The P0 nightly workflow ran `pnpm evals` without a command and would have failed; it now runs the
  sets and publishes.
- `actions/cache@v5` in the weekly job couldn't be checked against GitHub from here.
- PyDriller 2.12 and GitPython 3.1 come from PyPI; the plan names PyDriller.
- Provenance: the first P5 reports said commit 66b4c8f, but the code that produced them was
  uncommitted. Each run now records whether the tree was dirty, and publish warns about mixed sources.
  After the P5 commit, every set (G, M, A, R and both AI runners) was rerun on 3cc1bff in a clean
  worktree, and that run is the published report. Its counts match run 4 exactly, and R's labels match
  to the commit; only timings differ (M: p50 334 ms, p95 1.8 s).
- M's published maximum latency, 53 minutes on M-H2-043, is the laptop sleeping during the run (the
  Windows system log shows sleep from 13:09 to 14:01 IST), not the gate. The case takes 0.8–1.4 s in
  every other run, and a rerun of its operator (75 cases) peaked at 11 s.

## Checkpoint A

| Item              | State        | What's missing                                                                             |
| ----------------- | ------------ | ------------------------------------------------------------------------------------------ |
| Real eval numbers | Done         | G, M, A and R published at `/evals`. The AI rows are the harness check until a model runs  |
| Hero gate story   | Runs locally | runs on the stand-in models today. On free models it needs an NVIDIA or Groq key in `.env` |
| Live URL          | Not started  | a public deploy (plan: k3s on a free Oracle VM) needs the owner's approval and accounts    |
| 60-second clip    | Not started  | the owner records it, from the live URL or the local app                                   |

## P6: Tenancy, auth, tokens

| Item                                                                                                                                                 | State                                                                               | Evidence                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drizzle schema v2: tenancy and access, Better Auth's tables, reviews with findings, steps and citations; audit and usage events partitioned by month | Verified                                                                            | 11 tests in `packages/db/test/rls.test.ts`: a forged workspace id returns 0 rows from every tenant table; writes into another workspace are refused; every table with `workspace_id`, partitions included, has RLS enabled, forced and the tenant policy; the app role can't bypass RLS or edit audit events; the audit chain breaks at an edited row; partitions exist for this month and the next three |
| Better Auth: email and password, TOTP, passkeys, GitHub and Google sign-in                                                                           | Email, password and TOTP verified in the browser; passkeys and OAuth wired, not run | a signed-out visit to `/app/settings` goes to sign-in and comes back after it; a wrong password is refused; with TOTP set up in settings, sign-in asks for the code. Passkeys need an authenticator, and GitHub or Google sign-in needs OAuth apps registered under your accounts                                                                                                                         |
| Organizations, teams and invitations                                                                                                                 | Verified in the browser                                                             | an admin invited a release manager; the invitee signed up from the link, without an organization of their own, and joined with that role. A free plan's seats count pending invitations, and the fourth is refused (test)                                                                                                                                                                                 |
| Roles: admin, release_manager, developer, qa, cab, auditor                                                                                           | Verified                                                                            | `packages/services/test/access.test.ts` pins each role's grants. In the browser a release manager sees no model keys, and the API answers "your role (release_manager) can't manage model keys: that needs keys:manage"                                                                                                                                                                                   |
| API tokens (D.9)                                                                                                                                     | Verified                                                                            | service tests: scopes no wider than the creator's role, shown once, stored hashed, shrinking with the creator's role, stopping when revoked or expired, audited. In the browser a token made in settings ran a review (K4DK900224, PASS), got 403 on token management and 401 once revoked                                                                                                                |
| Sliding-window rate limits per token, user and client address                                                                                        | Verified                                                                            | 3 limiter tests, including a burst at the window boundary; tokens get `RateLimit-*` headers (120 a minute by default); requests without credentials are keyed on the address the trusted proxy saw, not on `X-Forwarded-For` entries the client wrote (test)                                                                                                                                              |
| Plan quotas (B.4)                                                                                                                                    | Verified                                                                            | shared AI reviews stop at the plan's limit even when requests race (test). A demo gets 3 live AI runs a day; in the browser the 4th review said "This demo's 3 live AI runs for today are used; they come back at 00:00 UTC. The deterministic gate still decided."                                                                                                                                       |
| Model keys (BYOK, D.9) and data modes (D.7)                                                                                                          | Verified with a fake provider; no real key added                                    | keys are checked with one call, sealed per workspace, never returned or stored in the clear; a workspace with keys gets its own router and leaves the shared quota alone; only an admin changes the data mode, and the change is audited (tests). Adding a key in the browser would have sent it to a real provider                                                                                       |
| `POST /v1/reviews` in Hono with token auth                                                                                                           | Verified                                                                            | 11 tests in `apps/api/test/reviews.test.ts`, among them a `reviews:read` token refused with 403, workspaces kept apart, and a cross-site browser request refused; the OpenAPI document describes the token scheme                                                                                                                                                                                         |
| Visitor demos with the persona switcher                                                                                                              | Verified in the browser                                                             | "Try the live demo" opens a demo workspace as Priya in about 4 s; as Sara, Run again is refused ("Sara (QA) can't start reviews: that needs reviews:write"); as Daniel, a stored review opens from the history; a demo lists only its own reviews. Purged after 24 hours with everything in it (test)                                                                                                     |
| Screens: sign-up, sign-in, onboarding, invitation, settings (workspace, tokens, model keys, members, security), review history                       | Verified in the browser                                                             | the walkthroughs above, with no console errors on the final loads; `next build` passes with 15 routes and the sign-in proxy                                                                                                                                                                                                                                                                               |

Done-when check:

- "An RLS test with a forged workspace ID returns 0 rows": met, for every tenant table, partitions
  included.
- "A token with only `reviews:read` gets a 403 when it tries to create a review": met
  (`apps/api/test/reviews.test.ts`). The answer names what's missing: "this token (scopes:
  reviews:read) can't start reviews: that needs reviews:write".
- "A new user goes from sign-up to first review in under 3 minutes": met. In the browser, from the
  landing page to the hero's BLOCK verdict took 31.6 s, including the automation's typing and waits;
  the review ran on the stand-in models, so a hosted model adds its own latency. Over HTTP alone,
  sign-up, a new organization and a stored review take about 1.1 s of server time (API test).

Deviations:

- The plan says to port v1's `POST /v1/reviews` and demo workspaces. This repository has no v1, so
  both were written new.
- The schema has the tables P6 uses: tenancy and access, Better Auth's tables, reviews, and the audit
  and usage events. Landscape, code, change, release, policy and integration tables arrive with the
  phases that use them. Roles are Better Auth access-control configuration, not a table.
- Expired demos are deleted by an hourly job in the API process. P8 moves it to a Temporal schedule.
- Passkeys and GitHub/Google sign-in haven't been exercised (ADR-021, residual risks).
- Model keys are for hosted providers only. Ollama Cloud keys and custom endpoints are refused on a
  hosted server, because a user-supplied URL is an SSRF risk.
- Team and enterprise plans get 100 and 500 shared AI reviews a day. The plan names no number.
- Until email delivery (P15), a development server writes invitation and password-reset links to the
  API log, without the address, and email verification is off.
- The rate limiter keeps its windows in the API process. A shared store is needed before a second
  replica.
- The development database is embedded PGlite (`DATABASE_URL=pglite:./data/pglite`), since Docker
  isn't running here; `.env.example` says how to use Postgres instead. In your `.env`, only that line
  changed.
- `TRIAGE_PROXY_HOPS` (default 1) says how many trusted proxies append to `X-Forwarded-For`.
- Biome skips drizzle-kit's generated `packages/db/drizzle/meta`.

## P7: Web app v2

| Item                                                                                                                                                | State                                        | Evidence                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Screens on the P0.5 tokens: dashboard, changes, release preview, landscape, evals; the hero, settings and review history brought onto the new shell | Verified in the browser and by Playwright    | each screen loads with live data in the production build; the screens are compared with I.4 in [the design review](design/p7-review.md)                                                                                                                                                                                                                                   |
| API for the new screens: `/v1/dashboard`, `/v1/changes`, `/v1/changes/{id}`, `/v1/landscape`, `/v1/release-preview`                                 | Verified                                     | 6 tests in `apps/api/test/landscape.test.ts`: systems on their route with what waits for each; one change with its blast radius; a release plan that pulls in the method the report calls and imports cleanly; a blocked change first on the dashboard with its findings in the heatmap; `changes:read` required                                                          |
| Delivery over the import history: routes, what waits for a system, drift, DORA's delivery metrics                                                   | Verified                                     | 8 tests in `packages/core/test/delivery.test.ts`: routes per line without sandboxes; released changes not yet in the target, oldest first; a change that skipped QA and a production change no transport explains flagged as drift; lead time, change failure rate and deployments per week over a window                                                                 |
| Live updates: server-sent events, fanned out through Valkey pub/sub                                                                                 | Verified; Valkey with an in-process stand-in | the review trace streams over `/v1/reviews/stream`; `/v1/events/stream` carries a workspace's events and none of another's (API test); the bus delivers through pub/sub to every replica, one channel per workspace, and drops malformed or foreign events (3 tests in `packages/services/test/bus.test.ts`). Locally the API runs the in-memory bus: Valkey needs Docker |
| Command palette, shortcuts, dark mode, tour                                                                                                         | Verified by Playwright                       | the palette finds K4DK900231 and opens it; `g` shortcuts move between screens and j and k through a list; the theme toggle flips and is remembered; the tour points at each part of the dashboard, Escape ends it, and its last step opens the hero change                                                                                                                |
| Storybook: every component in every state, light and dark                                                                                           | Verified                                     | 46 stories built; axe passes on every story in both themes (`e2e/storybook.spec.ts`)                                                                                                                                                                                                                                                                                      |
| Playwright golden path, also keyboard-only                                                                                                          | Verified                                     | `e2e/golden.spec.ts`: landing → demo as Priya → the review streams → a finding → its evidence, once with the mouse and once with the keyboard only (focus returns to the finding when the evidence closes)                                                                                                                                                                |
| The persona step that replaces v1's QA-approval step                                                                                                | Verified                                     | as Sara, "Run again" disappears and the stored verdict stays; back as Priya it returns (`e2e/app/flows.spec.ts`)                                                                                                                                                                                                                                                          |
| axe: 0 serious or critical                                                                                                                          | Verified                                     | the landing page, the hero with its evidence, and 9 screens in light and dark (`e2e/app/screens.spec.ts`), WCAG 2.2 AA tags                                                                                                                                                                                                                                               |
| Visual snapshots, light and dark                                                                                                                    | Verified                                     | 18 baselines: the 8 built screens and the hero with a finding's evidence open (`e2e/app/visual.spec.ts`)                                                                                                                                                                                                                                                                  |
| Lighthouse at 90 or more on the landing page and the dashboard                                                                                      | Verified                                     | see the table below                                                                                                                                                                                                                                                                                                                                                       |
| Interaction latency (INP) at most 200 ms                                                                                                            | Verified                                     | `e2e/app/inp.spec.ts`, at 4x CPU: typing a filter, j and k, the palette, the theme, a finding's evidence. Slowest over five runs: the first opening of a finding's evidence, 176 to 192 ms, and the first theme switch, 168 to 184 ms                                                                                                                                     |
| The whole Playwright suite                                                                                                                          | Verified                                     | 47 tests pass against the production build in about 5 minutes: the golden path twice, the demo setup, axe on every story, axe on 9 screens in two themes, 6 shell flows, 18 snapshots and the latency test                                                                                                                                                                |
| Repository checks                                                                                                                                   | Verified                                     | Biome clean; typecheck passes in all 10 packages; 699 unit tests pass in 9 packages; `next build` passes. The web app's unit-test command now leaves `e2e/` to Playwright: it had picked up the specs and would have failed CI                                                                                                                                            |
| Design review                                                                                                                                       | Done                                         | [`docs/design/p7-review.md`](design/p7-review.md)                                                                                                                                                                                                                                                                                                                         |

Lighthouse 13.8 on the production build, three runs per page and form, median by performance
(`pnpm --filter @triage/web lighthouse`):

| Page      | Form    | Performance (range) | Accessibility | Best practices | LCP    | TBT    | CLS | JavaScript (gzipped) |
| --------- | ------- | ------------------- | ------------- | -------------- | ------ | ------ | --- | -------------------- |
| Landing   | mobile  | 92 (90–93)          | 100           | 100            | 653 ms | 358 ms | 0   | 139 KB               |
| Landing   | desktop | 100                 | 100           | 100            | 218 ms | 14 ms  | 0   | 139 KB               |
| Dashboard | mobile  | 95 (94–97)          | 100           | 100            | 705 ms | 251 ms | 0   | 198 KB               |
| Dashboard | desktop | 100                 | 100           | 100            | 226 ms | 21 ms  | 0   | 198 KB               |

The machine's benchmark index was 1,064 to 1,101 during the runs. The one failing audit is the
dashboard's back/forward cache (an open event stream), which carries no score.

Done-when check:

- "The Playwright golden path passes (landing → demo → role → hero streams → finding → evidence),
  also keyboard-only": met (`e2e/golden.spec.ts`). The role is picked on the landing page, where each
  persona card starts the demo as that person.
- "axe: 0 serious or critical": met on every built screen in both themes, the hero with its evidence
  open, and every Storybook story.
- "Lighthouse ≥ 90 on the landing page and the dashboard": met for performance, accessibility and
  best practices, mobile and desktop, with LCP, layout shift and first-load JavaScript within I.1.
- "Every mockup difference is fixed or accepted in writing": done against the I.4 descriptions, since
  the Canva mockups don't exist yet ([design review](design/p7-review.md)).

Deviations:

- Screens read and write through the API rather than `packages/services` and Server Actions (I.5),
  so the browser, CI tokens and the OpenAPI document share one contract (ADR-022).
- The landing page renders per request rather than being prerendered: it shows the API's live
  status and the personas the API serves.
- No Canva mockups (P0.5 needs your Canva account), so the design review compares with I.4's
  descriptions. Audit (P9), Approve (P8) and Incident (P14) aren't built yet and have no snapshots.
- v1's failing step ("switch the persona to Sara before the QA approval") has no v1 here, and
  approvals arrive in P8. The persona switch itself is tested.
- Risk shows "not scored" until the risk model (P14), clean core "Not rated" until the advisor (P10),
  and fix patches, deploy and rollback arrive in P10 and P8.
- Opening a reviewed change shows its stored review; "Run again" spends a new AI run.
- Lighthouse and Playwright run locally, not in GitHub Actions: the app needs the ingested landscape
  (`data/`), which isn't in git. The CI job is an open item.
- INP is measured with the browser's Event Timing entries at 4x CPU, since Lighthouse has no lab
  INP. Lighthouse runs three times and keeps the median: single runs on this laptop vary by up to
  9 points.
- The dashboard's first load is 198 KB of the 200 KB JavaScript budget.
- The dashboard can't use the back/forward cache (an open event stream, `no-store`); Lighthouse
  lists it with no weight.
- Only the Latin and Latin Extended subsets of Inter and Roboto Mono are served; other scripts use the
  system fonts after them in the stack.
- Locally the API publishes events through the in-memory bus; the Valkey bus is tested against a
  stand-in, since Valkey needs Docker.
- Changes views are saved in the browser until a views table exists.
- The fixes for the budgets are in ADR-022: graphs, palette, help and the auth client load on
  demand; dialogs use `Backdrop` instead of Radix's scroll lock; fonts are preloaded through
  `next/font`.

## P8: Release orchestration

| Item                                                                                                   | State                                                                                                      | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A durable workflow runtime: history, replay, durable timers, signals, child workflows, retries, leases | Verified                                                                                                   | 9 tests in `packages/workflows/test/engine.test.ts`, among them a run finished by a second worker after the first stopped mid-activity, with the same idempotency key, and a run stopped when its code no longer matches its history. A test reads the workflow sources and fails on clocks, randomness, timers, I/O or imports from outside the package (`determinism.test.ts`). TRiage's own engine on Postgres; Temporal through an adapter ([ADR-023](adr/023-workflow-engine.md))                                                                                                                                                                                                                         |
| ReleaseWorkflow with configurable stages; approvals as signals                                         | Verified                                                                                                   | 14 tests in `packages/workflows/test/release.test.ts` and 12 in `packages/services/test/releases.test.ts`: checks, review, plan, simulation, QA, the QA and CAB approvals, the window, production, post-deploy checks. An approval counts only for the manifest its approver saw, and only from the stage's role                                                                                                                                                                                                                                                                                                                                                                                               |
| SLA timers with escalation and delegation                                                              | Verified                                                                                                   | an approval past its SLA escalates to the workspace's admins, and the approver can delegate (`release.test.ts`, the API's `/delegate`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Change windows and a freeze calendar                                                                   | Verified                                                                                                   | 8 calendar tests: windows in their own time zone across daylight saving and midnight, freezes that hold a window and end inside one. A release waiting for its window takes an earlier window booked meanwhile and waits out a freeze booked meanwhile (workflow and services tests). Booked in Settings                                                                                                                                                                                                                                                                                                                                                                                                       |
| Deploy through the simulator, post-deploy checks, the rollback saga                                    | Verified                                                                                                   | a failed deploy undoes the deploys before it, newest first; failing post-deploy checks roll their system back; a finished release rolls back on request (workflow, services and API tests, and in the browser). Every deploy and undo is keyed by the workflow's idempotency key and recorded with its effect in one transaction                                                                                                                                                                                                                                                                                                                                                                               |
| The urgent-fix path                                                                                    | Verified                                                                                                   | one approval, no waiting for the window, and the CAB's review due within 24 hours; it can still be rolled back while that review is pending (`release.test.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ABAP, CPI and MTA items, each with its own deploy activity                                             | Verified                                                                                                   | transports through the import simulator; integration packages and MTA archives through sample artifacts with versions, one of which fails its checks on purpose (`release.test.ts`, services tests)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Approvals by Slack buttons, a Teams card with a signed link, and email                                 | Slack verified end to end with a fake signing secret; Teams and email messages verified as built, not sent | Slack: a signed button press by a linked CAB member becomes the approval signal through `POST /v1/integrations/slack/interactions` (API test); requests older than five minutes, with a bad signature or from another Slack workspace are refused. Teams cards and emails carry a signed link that opens `/approve/[token]`. Without a Slack app, a Teams webhook or a mail server, a request is recorded as skipped with the reason (7 tests in `release-messages.test.ts`)                                                                                                                                                                                                                                   |
| Signed approval links and the phone approval page                                                      | Verified                                                                                                   | the link only finds the release: deciding needs a signed-in member with the stage's role. Tampered, foreign-key and expired links are refused (services and API tests); the browser test checks a link that doesn't verify                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Release autopilot                                                                                      | Verified                                                                                                   | TRiage proposes the next window's bundle: the oldest waiting transports and what they need, in import order, minus what the planner or the simulation stops, each with its reason. A person accepts all of it or some (services, API and browser tests). On the replayed landscape, where 939 transports wait for K4P, a freshly started API has the proposal in 87 s: 7 transports, and 33 left out with their reasons. Meanwhile it answers in a median of 2 ms (95th percentile 2.1 s, longest 4.9 s: one review's syntax check)                                                                                                                                                                            |
| `apps/worker` and the Temporal adapter                                                                 | Offline parts verified; the end-to-end run not yet                                                         | the workflows bundle for Temporal's sandbox, and the activities run in Temporal's mock activity context (`apps/worker/test/temporal.test.ts`). The 02:00 run on Temporal's time-skipping server is written and skipped: its server binary is downloaded on first use, which needs your approval                                                                                                                                                                                                                                                                                                                                                                                                                |
| Screens: releases, a release, the phone approval page, the calendar and approval channels in Settings  | Verified in the browser and by Playwright                                                                  | `e2e/app/release.spec.ts`: Meera builds a release from the plan, Sara signs off as QA, Arjun approves as the CAB, Meera deploys outside the window with a reason, the evidence downloads and she rolls it back; axe on the release, the list and the phone page in light and dark. Compared with I.4 in [the design review](design/p8-review.md)                                                                                                                                                                                                                                                                                                                                                               |
| Repository checks                                                                                      | Verified                                                                                                   | Biome clean on 497 files; typecheck passes in all 12 packages; 787 unit tests pass in 11 packages, one skipped (the Temporal run, which needs Temporal's test server); `next build` passes; 52 Playwright tests pass (the golden path, every app screen with axe in light and dark, the visual baselines and the stories). The gate's G set stays at 170/170 (blocker recall 100%, no false blocks) and the M set meets every threshold. Ingest's replay tests now allow 60 seconds: their setup starts a few dozen git processes and ran past 10 seconds while every package tested at once. The release flow's browser test waits for production's simulation before it decides to deploy outside the window |
| Design review                                                                                          | Done                                                                                                       | [`docs/design/p8-review.md`](design/p8-review.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Done-when check:

- "A worker killed mid-deploy resumes with every activity applied exactly once": met
  (`packages/services/test/crash.test.ts`). Real worker processes are killed before, inside and after
  a deploy's database transaction. A second worker finishes the release, and each transport is
  deployed and audited once.
- "A Slack approval reaches the workflow as a signal": met through the HTTP endpoint Slack calls
  (`apps/api/test/releases.test.ts`). The signed button press becomes the CAB's approval, the
  release's history records it as a signal, and the release moves on.
- "A time-skipping test shows a 2 AM import": met on TRiage's engine. The clock skips from the
  afternoon to 02:00 Berlin time, and production's import runs then, not before
  (`release.test.ts`, `releases.test.ts`). The same run on Temporal's test server is written and not
  yet run (see above).

Deviations:

- The workflows run on TRiage's own durable engine on Postgres by default, not on Temporal
  ([ADR-023](adr/023-workflow-engine.md)). Temporal is one setting away (`TRIAGE_WORKFLOWS=temporal`)
  and runs the same workflow code. Its native worker bridge (`@temporalio/core-bridge` 1.28.0) takes
  162 MB on disk.
- No Bolt: the API verifies Slack's request signature itself (HMAC, five minutes) and posts with
  `chat.postMessage`. Emails are HTML and text built in code, not React Email.
- Nothing was sent to Slack, Teams or a mail server: that needs a Slack app, a Teams webhook and an
  SMTP account, which only you can create. Slack and Teams are on the Team plan (B.4).
- Deploys go to the import simulator and sample CPI and MTA artifacts until TRiage Bridge (P12)
  connects real systems. Passkey-signed approvals arrive in P9.
- The autopilot plans the oldest 40 waiting transports and what the planner brings along for them,
  and simulates them in import order up to 100 changed objects; a larger transport is left out with
  the advice to plan it on its own. It answers 202 while it simulates, runs one simulation at a time
  at half the process's CPU, and keeps the result until the landscape, the workspace's deploys or its
  open releases change. The first browser run held the API for more than ten minutes: it simulated
  all 939 waiting transports and reviewed each earlier deploy again. Since then the planner and the
  simulator yield between steps, a workspace's earlier deploys are applied without another review
  (which also makes each deploy cheaper), a review re-checks only what its own import can alter, the
  warm-up parses each class's members ahead of time, and member lookups parse a class's definition,
  not its implementation. A deploy simulates its import before it opens its database transaction, and
  inside it uses that result only if the system's deploys are still the same. The gate's eval sets
  give the same results. A single review can still hold
  an embedded API for about five seconds on real code; in production the workflows run in the worker
  (`TRIAGE_WORKFLOWS=worker`), while proposals are still computed in the API.
- The hourly demo clean-up stays in the API process (P6 said P8 would move it to a schedule). The
  engine has no schedules yet, and the clean-up is idempotent.
- In `worker` mode without Valkey, live updates from the worker don't reach the browser; the worker
  logs a warning. Locally the engine runs in the API (`embedded`).
- The local development database (`data/pglite`) had empty release tables from an earlier draft of
  migrations 0002 and 0003. They were dropped and migrated again; no rows were lost.

## P9: Compliance vault

| Item                                                                               | State                                         | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v1's audit chain, and a daily Merkle root signed with Ed25519                      | Verified                                      | 15 tests in `packages/services/test/vault.test.ts`: RFC 6962's reference tree heads and audit paths, every leaf of every tree up to 33 leaves proven and nothing else, RFC 8032's first Ed25519 vector, each day's new events anchored once and linked to the day before, every event proven. A statement checks with OpenSSL and the PEM key ([ADR-024](adr/024-audit-anchors.md))                                                                                                                                                                               |
| Anchors recorded in Rekor                                                          | Built; recording off until you approve it     | the adapter uploads each day's signed statement as a `rekord` entry and checks the entry's inclusion proof up to the log's signed checkpoint. That check is verified on a real entry (log index 100,000,000), read from rekor.sigstore.dev with GET requests and kept as a fixture; changing one hash, the index, the checkpoint or its key fails it. Nothing has been posted: `TRIAGE_REKOR_ENABLED` stays `false`, and demo workspaces never post                                                                                                               |
| The verify page shows the inclusion proof                                          | Verified in the browser and by Playwright     | `/app/audit`: the chain's check (where it breaks, if it does), each anchor's signature and root, and for every event a proof that opens under it with its leaf, path and whether it leads to the signed root (`e2e/app/vault.spec.ts`)                                                                                                                                                                                                                                                                                                                            |
| Rego: the six controls, separation of duties, freeze windows and a required ticket | Verified                                      | `packages/policies/rego/triage`: template, critical, urgent, conditional, signatures, evidence, sod, freeze, ticket, and override (so one override can't undo the pack). 109 tests in `packages/policies` run every Rego test through the interpreter; a mutation check (one condition flipped in each control) failed the pack's tests every time. 21 tests in `packages/services/test/policy.test.ts` decide real releases: QA's sign-off without evidence, an unsigned CAB approval, a builder approving their own release, a freeze, a pack that can't decide |
| Monaco policy editor                                                               | Verified in the browser and by Playwright     | `/app/policies`: the pack's files in Monaco with Rego highlighting, self-hosted. A change is saved as a draft with the pack's tests run, its problems marked at their line; it activates only while the tests pass. The browser test saves a comment, backtests it, activates it, then saves broken Rego and sees activation refused                                                                                                                                                                                                                              |
| `opa test` in CI                                                                   | Written, not run                              | CI's `policies` job runs `opa check` and `opa test`; nothing has been pushed, and the `opa` binary isn't installed here ([ADR-025](adr/025-policy-engine.md))                                                                                                                                                                                                                                                                                                                                                                                                     |
| Backtesting over the last 90 days                                                  | Verified                                      | 9,000 decisions over 90 days replayed in 2.4–2.6 s while every package tested at once (3.2 s in an earlier run). Under the shipped pack nothing changes; with signatures made a warning, exactly the 3,000 decisions denied only for an unsigned approval would pass                                                                                                                                                                                                                                                                                              |
| Passkey-signed approvals                                                           | Verified, with Chrome's virtual authenticator | the challenge is the SHA-256 of the release manifest. 7 tests in `passkeys.test.ts` refuse a signature over another manifest, from another site, without the person verified, or replayed. The release flow in the browser registers a passkey and signs the CAB's approval ([ADR-027](adr/027-signed-approvals-and-evidence-packs.md))                                                                                                                                                                                                                           |
| Evidence pack v2 and the auditor's bundle                                          | Verified                                      | a signed pack: the record (JSON), the PDF (pdfkit, with the plan's footer and glyph fixes), a manifest of every file's SHA-256, its Ed25519 signature, the key, and `verify.mjs`, which checks all of it with plain Node. 7 tests in `evidence.test.ts`: every check passes, and each kind of tampering fails the check meant to catch it. "Auditor bundle (ZIP)" on a release downloads it in one click (browser test); the bundled API renders the PDF                                                                                                          |
| Auditor portal (read-only role)                                                    | Verified                                      | every permission of the auditor role is a read (`access.test.ts`); in the browser, Daniel reads the trail and asks the copilot, and the policy editor is read-only for him                                                                                                                                                                                                                                                                                                                                                                                        |
| Audit copilot                                                                      | Verified                                      | a question becomes one read-only query over eight allowlisted views, as a database role that can't write and under RLS; the answer cites rows ([ADR-026](adr/026-audit-copilot.md)). 17 tests in `copilot.test.ts` (the checker, every template on two seeded workspaces, a scripted model whose refused and failing queries are fed back, citations checked), the role's tests in `packages/db/test/rls.test.ts`, 7 API tests, and the browser test                                                                                                              |
| Repository checks                                                                  | Verified                                      | Biome clean on 570 files; typecheck passes in all 13 packages; 987 unit tests pass in 13 packages, one skipped (the Temporal run, which needs Temporal's test server); `next build` passes; 62 Playwright tests pass in one run (the golden path on a freshly started API, the release and vault flows, every app screen with axe in light and dark, the visual baselines and the stories). The gate's G set stays at 170/170 (blocker recall 100%, no false blocks) and the M set (1,180 cases) meets every threshold                                            |
| Design review                                                                      | Done                                          | [`docs/design/p9-review.md`](design/p9-review.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Done-when check:

- "Editing one audit row makes verification fail at that row": met (`vault.test.ts`). An edit to one
  event's data makes verification fail at that event. An edit hidden by re-hashing the chain after
  it still fails, at the anchor that covers it.
- "The Rekor entry verifies with `rekor-cli`": not met. Installing `rekor-cli` and posting to the
  public log both need your approval. TRiage's own check of an entry, the one `rekor-cli verify`
  makes (the inclusion proof up to the signed checkpoint), passes on a real entry.
- "A 90-day backtest runs in under 5 seconds": met. 9,000 decisions in 2.4–3.2 s across runs,
  database reads included.

Fixed during the checks:

- The full browser run failed once on the golden path: a freshly started API spends its first minute
  loading and parsing the replayed history's code, pausing for 2–4 s at a time (4.2 s at most, with a
  health check every 200 ms), and the change page, which waited for that code, read nothing in 20 s
  and answered "not found". Now the change answers at once and its blast radius follows once the
  code has loaded (the page asks for it), only the API's own 404 means "not found", a busy or
  unreachable API gets a page that tries again by itself, and server-side reads wait up to 15 s (the
  landing's 5 s). By hand on a cold API: the change opens in about 3 s, its review finishes in about
  25 s, and the blast radius follows.
- The same run showed the web app's proxy failing calls with `ECONNRESET`: it reused a kept-alive
  connection just as the busy API closed it. The API now keeps idle connections for 65 s, so the
  client always closes first.
- The light-mode policy editor baseline failed once: Monaco shows its scrollbar and folding marks
  while the pointer rests on it. The test moves the pointer away first.

Deviations:

- Rego is evaluated by TRiage's own interpreter of the Rego v1 subset the pack uses, not OPA compiled
  to WASM: compiling needs the `opa` binary, which needs your approval ([ADR-025](adr/025-policy-engine.md)).
  The sources are plain Rego v1, and CI runs them under OPA once the repository is pushed.
- By default the policy requires test evidence for QA's sign-off and a passkey signature for the
  CAB's approval. A workspace changes either in the policy's configuration (deny, warn or off).
- Questions the templates don't cover need a model: the workspace's own key, or one of its shared AI
  runs for the day. Locally the stand-in answers a few keyword questions and refuses the rest.
- The copilot's database role can read the eight tables under its views (a `security_invoker` view
  needs that); the SQL checker keeps queries to the views' columns ([ADR-026](adr/026-audit-copilot.md)).
- The API's bundle now copies a data file of pdfkit's (`data.trie`) beside `server.mjs`, and the
  container copies the whole `dist/` folder.
- The services and API test suites allow 30 seconds a test and 60 a hook (`vitest.config.ts`): with
  every package testing at once, the first test of a release chain and one file's set-up ran past
  vitest's defaults (5 and 10 seconds) and failed the tests after them.

## Checkpoint B

The plan's day-40 stopping point: "a multi-tenant SaaS. Strangers can sign up, add a free model key,
run reviews and ship releases with approvals and evidence."

| Item                                      | State        | What's missing                                                                                                                                           |
| ----------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign up                                   | Runs locally | email and password, passkeys and TOTP work; GitHub and Google sign-in need OAuth apps that only you can create                                           |
| Add a free model key                      | Runs locally | keys are stored encrypted and checked with fake keys in tests; no real provider key has been tried                                                       |
| Run reviews                               | Runs locally | on the stand-in models; free models need an NVIDIA or Groq key in `.env`                                                                                 |
| Ship releases with approvals and evidence | Runs locally | the browser test takes a release from plan to production with QA's evidence and a passkey-signed CAB approval, then downloads the signed evidence bundle |
| Strangers                                 | Not started  | a public deploy (plan: k3s on a free Oracle VM) needs your approval and accounts                                                                         |

## P10: Clean core advisor

| Item                                                               | State                                     | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A level A to D for every SAP object a custom object uses           | Verified                                  | `packages/core/src/cleancore`: SAP's Cloudification Repository at commit `b59b7b9` (53,698 objects once indexed), ATC's mapping (released A, classic API B, internal C, no API D; deprecated B with a successor, C without), writes to SAP tables D, and anything below A in an ABAP Cloud object D ([ADR-028](adr/028-clean-core-advisor.md)). 18 tests in `packages/core/test/cleancore.test.ts`                                                                                                                                       |
| Rollups per transport, package and system, and the trend over time | Verified                                  | 10 tests in `packages/services/test/cleancore.test.ts`. On the replayed K4P: 729 code objects, A 130, B 36, C 327, D 36, and 200 that use no SAP object. The trend grades all 15,576 versions K4P ran, in about 5 minutes once per API start, at most 3.0 GB; its last month equals the live rollup                                                                                                                                                                                                                                      |
| Successor APIs                                                     | Verified                                  | each use lists the repository's successors with their own level. The review agent's `clean_core_status` tool now reads the same advisor (27 agent tests)                                                                                                                                                                                                                                                                                                                                                                                 |
| Fix patches shown only if abaplint finds nothing new               | Verified                                  | rules first (an ABAP SQL read of BSEG, KNA1, MARA, T001 or VBAK rewritten to its successor view, each column keeping its old name), a model second; `checkPatch` compares the target with and without the patch. Tests cover a verified, a broken, a misplaced, an unchanged and a declined patch. In the browser, "Suggest a fix" on K4DK900592 rewrites the BSEG read to `I_OPERATIONALACCTGDOCITEM` and shows "Checked with abaplint in K4P: no new findings"                                                                         |
| SARIF export                                                       | Verified                                  | SARIF 2.1.0 for an object, a package and a change (`application/sarif+json`): API tests and the browser test                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Policy hook: no Level D in transports headed for PRD               | Verified                                  | the Rego control `clean_core`: by default it denies production deploys that introduce Level D. Its Rego tests, and policy tests on real releases (K4DK900610, which writes BSEG, is denied; Level C passes). A mutation check (seven conditions flipped one at a time) failed the pack's tests every time                                                                                                                                                                                                                                |
| API                                                                | Verified                                  | `GET /v1/objects/{name}/clean-core` and `GET /v1/packages/{name}/clean-core` (plan G), plus the system, its trend, a change, a batch of changes' levels and fixes; 7 tests in `apps/api/test/cleancore.test.ts`. A 503 while a system's code loads says when to ask again (`Retry-After: 5`)                                                                                                                                                                                                                                             |
| Screens                                                            | Verified in the browser and by Playwright | the change's clean-core panel with its fix flow, level chips on the changes list, and `/app/clean-core` (levels, trend, packages worst first, SARIF per package); axe in light and dark, visual baselines, and the flows in `e2e/app/clean-core.spec.ts`                                                                                                                                                                                                                                                                                 |
| Demo story                                                         | Verified in the browser                   | the demo's Aisha has an open transport, K4DK900592, whose posting report reads BSEG: Level C, with the successor CDS view and a checked patch (the plan's 1:00 beat)                                                                                                                                                                                                                                                                                                                                                                     |
| Evaluation                                                         | Verified                                  | `pnpm evals:cleancore` (set CC, 17 minutes): levels correct 260/260, being E.2's operator 12 (60 writes to SAP tables and 60 uses below Level A in ABAP Cloud objects, all Level D) and the 140 clean-core labels on G's code; level probes 100/100 (20 each for Levels A to D, and Level A in an ABAP Cloud object); 160/160 harmless edits keep the level and the uses; rule patches 100/100 verified, and all 100 shown pass a fresh abaplint run of the whole repository. G stays 170/170 and M 1,180/1,180 after the parser changes |
| Repository checks                                                  | Verified                                  | Biome clean on 595 files; typecheck passes in all 13 packages; 1,038 unit tests pass in 12 packages, one skipped (the Temporal run, which needs Temporal's test server; the web app's tests are its browser tests); `next build` passes; 69 Playwright tests pass in one run (the golden path, the release, vault and clean-core flows, every app screen with axe in light and dark, the visual baselines and the stories). G stays 170/170 and M 1,180/1,180                                                                            |
| Design review                                                      | Done                                      | [`docs/design/p10-review.md`](design/p10-review.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

Done-when check:

- "The level is correct at least 99% of the time on clean-core mutations": met, 100% (260/260, 95% CI
  98.5 to 100) on operator 12's 120 mutants and G's 140 labels, with the probes at 100/100.
- "At least 95% of the patches shown pass abaplint": met, 100% (100/100, 95% CI 96.3 to 100). The product
  shows a patch only after its own abaplint check; the eval checks each one again with a fresh run of
  the whole repository, so the number doesn't rest on the check it measures.

Fixed during the work:

- A write to an internal table read as a write to an SAP table: abaplint parses
  `MODIFY lt_format FROM ls_format` as a database statement. A write whose target the code declares
  as a variable is no longer one, and one ZABAP2XLSX object went from D to C. All 36 Level D
  objects left in K4P are abapGit serializers that write SAP repository tables (TADIR, TSTC,
  PROGDIR and the like).
- Grading K4P's history ran the API out of memory after about 9,800 of 15,576 versions: the parse
  and fact caches (20,000 entries each, with token lists) filled with one-off old versions. The
  history pass now runs without them and yields every 25 ms; it peaked at 3.0 GB and settled back to
  1.9 GB.
- The packages table clipped its last column beside the trend at 1,280 px; both now take the full
  width. Badges named themselves with `aria-label` on a `span`; they now carry screen-reader text.
- The changes list showed its clean-core chips only in tables at least 1,024 px wide, so not at
  1,280 px with the sidebar open; they now show from 768 px. The browser test had passed anyway,
  since it read the chip's text without checking it was visible: it now checks.
- The browser tests now wait for a freshly started API to load K4P's code (a minute) wherever a
  screen needs it, instead of assuming an earlier test warmed it up, so each also passes on its own.

- The stand-in cassette for set G's AI runs was stale at the P10 commit: the new
  `clean_core_status` tool changes every request, so a strict replay missed all of them
  (`pnpm evals:ai --runner standin --cassette replay --strict`). The clean-checkout run caught it,
  and the cassette was re-recorded in the next commit (152/152 decisions, 294 of 294 responses
  replayed).

Deviations:

- Clean core advises and the release policy enforces: it is not a 15th gate check, so the gate's
  decisions on G don't change ([ADR-028](adr/028-clean-core-advisor.md)).
- Rules fix reads of five tables with known field mappings. Anything else needs a model, so a
  provider key; locally the stand-in proposes nothing and the panel says so. The offline evaluation
  measures the rule path.
- An SAP object the repository doesn't list is Level C ("not classified").
- The trend lives in the API's memory: it is graded again after every restart.

## P11: Integration Suite and BTP governance

| Item                                                          | State                                     | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| iFlow model and semantic diff                                 | Verified                                  | `packages/core/src/cpi/model.ts` and `diff.ts` (the model moved from ingest to core): adapters and their endpoints, steps, scripts, mappings, security references and parameters, compared by meaning rather than XML; 30 core tests, 16 in ingest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The 10 CPI rules                                              | Verified                                  | `packages/core/src/cpi/rules.ts`, each finding at an adapter, step, script line or parameter, credentials masked; 28 golden CPI cases; set I catches 333/333 rule mutations of SAP's recipes at their place (100/100 script findings on the exact line) and blocks none of 168 harmless edits. On the 325 unmutated recipes, as if headed for production: 371 missing and 134 invalid parameters (samples ship placeholders), 216 processes without an exception subprocess, 51 payload attachments (49 unguarded, 2 behind a switch that ships on), 42 HTTPS senders without CSRF protection, 38 endpoints on two non-production hosts (an SAP demo system named `dev`, Amazon's selling-partner sandbox), 7 credentials (masked) and 2 unbounded retries |
| Parameter manager per stage, with validation and drift checks | Verified                                  | `packages/services/src/integration`: values per workspace and stage that replace the tenant's in every review and deploy; URLs, switches and credential aliases validated, secrets refused, each change audited; drift: a parameter one stage lacks, an endpoint two stages share, a value that differs from what is deployed. 11 services tests, 6 API tests                                                                                                                                                                                                                                                                                                                                                                                              |
| Business-change bundles                                       | Verified                                  | a ticket's changes, two or more with an iFlow package or MTA among them, ready for a stage when none blocks; on the change review and `/app/integration`. The demo's SD-1057 is K4DK900231, com.kestrel.pricing 2.1.0 and kestrel.pricing-1.5.0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| MTA diff: modules, services, plans, scopes                    | Verified                                  | `packages/core/src/btp/mta.ts`, with the deployer's version rule; 16 core tests with the contract diff; set I: 21/21 blockers caught on CAP sflight's descriptor, no false blocks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| OData contract diff (EDMX and CDS)                            | Verified                                  | `packages/core/src/btp/contract.ts`: removed properties, narrowed types and changed keys block, as do removed sets, navigation and operations; CAP projections resolved through their column lists. Set I: 335/335 breaking mutations blocked and named at their place, 0/258 harmless ones blocked, on cap-sflight's and cap-risk-management's CDS and API_BUSINESS_PARTNER's EDMX                                                                                                                                                                                                                                                                                                                                                                        |
| Artifact versions for backup and rollback                     | Verified                                  | `artifact_backups` (migrations 0006 and 0007: RLS, no UPDATE or DELETE): the running version and its parameter values copied and hashed before a deploy replaces them, restored on rollback, refused if the hash no longer matches. Release workflow revision 2 reviews iFlow packages and MTAs; services release tests, 14 RLS tests                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Golden cases: 40 CPI/BTP                                      | Verified                                  | G is 210 cases (152 gate, 18 planner, 28 CPI, 12 BTP): 210/210, blocker recall 102/102, no false blocks (0/108)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| API                                                           | Verified                                  | `GET /v1/integration`, `GET /v1/integration/iflows/{id}`, `PUT /v1/integration/iflows/{id}/parameters`, `GET /v1/integration/artifacts/{kind}/{ref}/history`, `GET /v1/business-changes`, `GET /v1/changes/{id}/business-change`; 6 API tests, all in the OpenAPI document                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Screens                                                       | Verified in the browser and by Playwright | the business change on the change review, `/app/integration` and the iFlow screen with the parameter manager; axe in light and dark, visual baselines                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Demo story                                                    | Verified by Playwright                    | the 1:15 beat in `e2e/app/integration.spec.ts`: from the hero change's business change to com.kestrel.pricing, two CPI rules block for K4P (a QA endpoint, payload logging on), and setting K4P's endpoint and switching logging off in the parameter manager turns the review to Pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Evaluation                                                    | Verified                                  | set I (`pnpm evals:integration`, about a minute): 1,174 mutations of SAP's own content, every decision right (1,174/1,174, 95% CI 99.7 to 100). G 210/210; M, A, the AI runs and CC as before: M 1,180/1,180 (880 of 880 blockers caught, none of 300 harmless changes blocked, every line exact); in A no injection succeeded against the rules, the stand-in or the reviewer, and none of 287,229 screened inputs was flagged; the AI offline run differs from the rules only on G-ABAP-172, the known business-meaning limit, and the stand-in's cassette replays strictly, 294 of 294 responses; CC levels 260/260, probes 100/100, harmless edits 160/160, rule patches 100/100 verified and all 100 shown passing a fresh abaplint run               |
| Repository checks                                             | Verified                                  | Biome clean on 640 files; typecheck passes in all 13 packages; 1,163 unit tests pass in 12 packages, one skipped (the Temporal run); `next build` passes; 80 Playwright tests pass in one run (the golden path; the release, vault, clean-core and integration flows; every app screen with axe in light and dark; the visual baselines; the stories), the latency test at 160 ms on the changes list and 152 ms on the review                                                                                                                                                                                                                                                                                                                             |
| Design review                                                 | Done                                      | [`docs/design/p11-review.md`](design/p11-review.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Done-when check:

- "All 40 golden cases pass": met, 28 CPI and 12 BTP, and G as a whole 210/210.
- "The contract diff catches every breaking-change mutation in the tests": met, 335/335 in set I (95%
  CI 98.9 to 100), each blocked and named at the property, key, action or set it edited, with none of
  258 harmless edits blocked.

Fixed during the work:

- The MTA diff warned about the same version with new content only when modules, resources or
  requirements changed: a new path, parameter or build setting under the same version passed, though
  backups and rollbacks are keyed by version. Set I's `same_version_new_content` caught it (0 of 5
  warned); the diff now compares the whole descriptor.
- Set I's first run failed 64 of 1,174 cases: five were the MTA bug above, the rest the operators' own
  expectations (script lines off by one where the pattern swallowed the line break after
  `processData`'s brace, run-time hosts like `${property.host}` taken for endpoints, URL-shaped tenant
  values for host-only parameters, a CDS type found in the element's name). Each was fixed in the
  operator, not by loosening the scoring.
- Set I's unit test found two bugs in its own CDS reader: a one-line column list (`{ ID, Name }`) read
  as exposing nothing, and a projection's start ran back over the statement before it. Neither shape
  occurs in SAP's samples, so the run's numbers didn't move.
- Business changes listed every ticket with two transports, a few hundred from the replayed history;
  they now need an iFlow package or an MTA. Their readiness line claimed "a release ships all of it or
  none", which releases don't do; it now says only how many block.
- Release workflow revision 2 reviews iFlow packages, so com.kestrel.pricing 2.1.0 now blocks for K4P:
  the approval tests release com.kestrel.orders 1.4.2 instead, and the autopilot and dashboard count
  TMS transports only.
- The latency test (plan I.1: INP at most 200 ms, on a CPU four times slower) failed. A theme switch on
  the changes list took 216 to 296 ms, and opening a finding's evidence 184 to 256 ms; P10's last runs
  measured 136 to 200 and 168 to 176. There were three causes, each fixed where it arose:
  - The list drew 12 rows past the fold, and every restyle paid for them. It now draws 4, enough for
    j and k.
  - Tailwind's preflight reset every element's `::before` and `::after`, which makes the browser style
    both for every element on each restyle. The design system now carries Tailwind's preflight without
    that reset (`packages/ui/preflight.css`), and a test holds the copy to the installed Tailwind's.
  - P10's clean-core panel and this phase's business-change panel re-rendered on every finding click.
    They are now memoized like the review's other panels.

  Over five runs afterwards: 136 to 144 ms and 136 to 152 ms.
- Four browser tests took the hero's row in the unfiltered changes list as the sign that the list had
  loaded. With fewer rows drawn, that row is no longer among them, so the tests wait for the first row
  instead. The shortcut test pressed `g` `c` as soon as the server's heading showed, which can be before
  the page listens for keys; it now presses again until the page answers.

Deviations:

- Integration reviews are deterministic: they don't call the AI reviewer and spend no AI quota
  ([ADR-029](adr/029-integration-governance.md)).
- TRiage doesn't read a real Integration Suite tenant: tenant values come from the sample landscape.
  Reading one needs an OAuth client for its API.
- Business changes don't constrain releases: a release may carry part of one.
- Set I doesn't mutate MTA scopes: sflight's xs-security.json is not in the local clone. Unit tests
  cover scope changes.
