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
