# Architecture decision records

| ADR                                               | Decision                                                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [001](001-monorepo.md)                            | One monorepo with pnpm workspaces and Turborepo                                                            |
| [002](002-temporal.md)                            | Temporal for release orchestration (amended by ADR-023)                                                    |
| [003](003-llm-gateway.md)                         | LiteLLM gateway, with roles and budgets owned by packages/ai                                               |
| [004](004-model-roles.md)                         | Code names model roles, never models                                                                       |
| [005](005-rls.md)                                 | Tenant isolation with Postgres row-level security                                                          |
| [006](006-opa.md)                                 | Release policy as code with OPA, compiled to WASM                                                          |
| [007](007-audit-integrity.md)                     | Tamper-evident audit log, with optional anchoring in Rekor                                                 |
| [008](008-k3s.md)                                 | k3s on one free ARM VM                                                                                     |
| [009](009-bridge.md)                              | TRiage Bridge connects out from the customer's network                                                     |
| [010](010-eval-policy.md)                         | Evaluation policy: pre-registration, sealed held-out set, CI gates                                         |
| [011](011-toolchain-versions.md)                  | Toolchain versions differ from the plan                                                                    |
| [012](012-visual-design.md)                       | Visual design system                                                                                       |
| [013](013-planner-policy.md)                      | Planner and simulator policy v1                                                                            |
| [014](014-structural-syntax.md)                   | Syntax checks beyond abaplint, and one syntax finding per object                                           |
| [015](015-mutation-testing.md)                    | Mutation testing of the gate checks runs in place                                                          |
| [016](016-real-code-ingestion.md)                 | Real code ingestion: git as the content store, commits as transports                                       |
| [017](017-ai-router.md)                           | One router chooses the model; budgets are reserved before every call                                       |
| [018](018-review-agent.md)                        | The review agent speaks a JSON protocol and may cite only what it was shown                                |
| [019](019-eval-harness.md)                        | How the evaluation sets are built and how AI runs are made reproducible                                    |
| [020](020-model-bakeoff.md)                       | Model bake-off: protocol now, assignment once it runs                                                      |
| [021](021-accounts-and-api-access.md)             | Accounts, workspaces and API access: Better Auth in the API, tokens, quotas, BYOK                          |
| [022](022-web-app-v2.md)                          | Web app v2: data through the API, loading on demand, and what the budgets took                             |
| [023](023-workflow-engine.md)                     | Release workflows on TRiage's own durable engine, and on Temporal by an adapter                            |
| [024](024-audit-anchors.md)                       | Daily audit anchors: a Merkle root signed with Ed25519, recorded in Rekor                                  |
| [025](025-policy-engine.md)                       | Release policies in Rego, on TRiage's interpreter of the Rego v1 subset until OPA                          |
| [026](026-audit-copilot.md)                       | The audit copilot: allowlisted read-only views, templates first and a model second, answers that cite rows |
| [027](027-signed-approvals-and-evidence-packs.md) | Passkey-signed approvals over the manifest, and evidence packs that check without TRiage                   |
| [028](028-clean-core-advisor.md)                  | Clean core advises and the release policy enforces; fixes are shown only when abaplint finds nothing new   |
| [029](029-integration-governance.md)              | iFlow packages and MTAs go through the gate, with each stage's parameter values                            |
| [030](030-retrofit.md)                            | Retrofit maintenance imports into an isolated project snapshot                                             |
| [031](031-test-intelligence.md)                   | Test impact, ABAP Unit and CPI generation, and approval evidence                                           |
| [032](032-incident-intelligence.md)               | Deployment comparisons, ranked incident evidence, rollback safeguards and calibrated change risk           |
| [033](033-developer-platform.md)                  | Scoped API clients, signed events and integration boundaries                                               |
| [034](034-analytics.md)                           | Hourly landscape comparisons, executive reporting, change calendar and digest delivery                     |
| [035](035-sap-bridge.md)                          | Outbound ADT agent, consent, shadow reviews and live evaluation                                            |
