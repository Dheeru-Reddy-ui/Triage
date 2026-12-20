# TRiage

**The agentic release gate for SAP.** TRiage reviews every transport, iFlow package and MTA before it
moves to the next system. Fourteen deterministic checks decide first; an AI reviewer on free open-weight
models can only add findings, and only with verified citations. Releases then run as durable workflows
with signed approvals and a tamper-evident audit trail.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.png">
  <img alt="The review of transport K4DK900231: blocked by the deterministic checks with a predicted import return code of 8, because the method it calls arrives only with K4DK900224, which is not imported yet; text in the code that tries to instruct the reviewer is treated as data." src="docs/images/review-light.png">
</picture>

## Status

A work in progress, built phase by phase against a written plan: P0 to P11 are done, P12 to P19 are
planned. [The build log](docs/build-log.md) records each phase's checks, its evaluation results and
what was fixed along the way.

| Phase | Scope                                                                                      | Status  |
| ----- | ------------------------------------------------------------------------------------------ | ------- |
| P0    | Foundations, walking skeleton, local stack, the held-out set sealed before any engine code | Done    |
| P0.5  | Design system: tokens, primitives, Storybook                                               | Done    |
| P1    | Domain engine: the 14 gate checks, planner, simulator, blast radius                        | Done    |
| P2    | Real code ingestion: abapGit repositories and their history                                | Done    |
| P3    | Free-model AI layer                                                                        | Done    |
| P4    | Review agent with citations and a cross-lab verifier                                       | Done    |
| P5    | Evaluation system                                                                          | Done    |
| P6    | Tenancy, auth, API tokens, quotas, visitor demos                                           | Done    |
| P7    | Web app v2: live updates, the command palette, quality gates                               | Done    |
| P8    | Release orchestration: durable workflows, approvals, the autopilot                         | Done    |
| P9    | Compliance vault: anchored audit trail, Rego policies, signed approvals, the audit copilot | Done    |
| P10   | Clean core advisor: levels, successor APIs, verified fixes                                 | Done    |
| P11   | Integration Suite and BTP governance: CPI rules, parameters, contract and MTA diffs        | Done    |
| P12   | Retrofit studio                                                                            | Planned |
| P13   | Test intelligence                                                                          | Planned |
| P14   | Incident copilot and risk intelligence                                                     | Planned |
| P15   | Developer platform and integrations                                                        | Planned |
| P16   | Landscape radar and analytics                                                              | Planned |
| P17   | TRiage Bridge: live SAP systems                                                            | Planned |
| P18   | Hardening                                                                                  | Planned |
| P19   | Launch: the held-out set opens                                                             | Planned |

What is real and what isn't yet:

- **The demo is fictional; the evaluations also run on real code.** The demo company, Kestrel Retail,
  its systems K4D, K4Q and K4P, their transports and people are made up. Sets M, CC and I mutate real
  code instead: five public abapGit repositories, SAP's Cloudification Repository and SAP's own CAP
  samples and integration recipes, each pinned to a commit in [data/sources.json](data/sources.json)
  ([sources and licenses](docs/data-sources.md)).
- **No live SAP system yet.** Imports are simulated, as predicted return codes; connecting real
  systems is P17.
- **The AI reviewer is measured only with a stand-in so far.** Its numbers come from a deterministic
  stand-in and recorded responses: they test the agent's plumbing and its guards (verified citations,
  the rule that it can only add findings, the injection screen), not a model's judgment. No hosted
  model has been evaluated yet; that needs provider keys.
- **The held-out set stays sealed** until launch; its hashes are below.

## Latest evaluation

P11's run, with every set at commit `09f8f68` on a clean tree. All 12 targets measured so far are met:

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

Not measured yet: the AI's decisions on hosted models (that needs provider keys), the judge's
agreement with human labels (that needs the labels) and the risk model (P14).

How each number is made is in [docs/evals.md](docs/evals.md); the metrics were defined before any
engine code, in [docs/metrics.md](docs/metrics.md). Every run records its commit and whether the tree
was clean, and [evals/published/latest.json](evals/published/latest.json) holds this one.

## Screens

**Planning a release.** The planner orders the three transports (K4DK900231 needs K4DK900224 first)
and simulates each import into K4Q and K4P; approvals by QA and then the CAB come before the deploy.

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
  <img alt="The evals page: the plan's targets with Wilson 95% intervals, every one measured so far met." src="docs/images/evals-light.png">
</picture>

## Pre-registration

The held-out evaluation set was written, labeled with the frozen [gate policy v1](docs/gate-policy.md)
and sealed before any engine code existed. The [metric definitions](docs/metrics.md) were fixed at the
same time.

|                                                               | SHA-256                                                            |
| ------------------------------------------------------------- | ------------------------------------------------------------------ |
| Held-out set H, plaintext (120 cases)                         | `5ce44e860956eb9476b4ee8a61d5c89193a7f070e84d59c466ffb2a70dfea31f` |
| Held-out set H, ciphertext (`evals/heldout/heldout.yaml.age`) | `7696355eb0140cfee49f58f111af49cd335c6cabcaf47991a1f96e37f73376dd` |

H opens once, at launch, against a committed engine. See [evals/heldout](evals/heldout/README.md) for
what it contains, how to verify it, and its limitations.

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

The other sets first fetch the pinned repositories; [docs/evals.md](docs/evals.md) has the commands.

## Repository layout

| Path                 | What it holds                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `apps/web`           | the web app (Next.js)                                                                                        |
| `apps/api`           | the API (Hono, OpenAPI 3.1)                                                                                  |
| `apps/worker`        | runs the release workflows outside the API: TRiage's own engine, or a Temporal worker                        |
| `apps/ml`            | the ML service (Python): the prompt-injection screen and the risk model's data pipeline                      |
| `packages/core`      | the pure engine: the 14 gate checks, planner, simulator, blast radius, clean core, CPI and BTP rules. No I/O |
| `packages/ai`        | the free-model AI layer: roles, prompts, quotas, circuit breakers, BYOK, the merge rule and the review agent |
| `packages/policies`  | the release policy pack in Rego, and the Rego v1 interpreter that evaluates, tests and backtests it          |
| `packages/workflows` | the durable release workflow                                                                                 |
| `packages/services`  | application services: auth, workspaces, API tokens, quotas, audit, demo workspaces, releases                 |
| `packages/db`        | the Postgres schema, migrations, row-level security; PGlite for tests and local development                  |
| `packages/ingest`    | real code ingestion: abapGit repositories and their history, CPI iFlows, MTA and CAP projects                |
| `packages/evals`     | the evaluation sets, harness and held-out tooling                                                            |
| `packages/ui`        | the design system                                                                                            |
| `packages/config`    | env schemas and the local port map                                                                           |
| `infra/`             | docker compose, Helm chart, OpenTofu, LiteLLM gateway config                                                 |
| `evals/`             | the golden cases, the sealed held-out set, recorded AI responses and the published results                   |
| `docs/`              | ADRs, the build log, gate and planner policy, metrics, evaluation and data-source notes, design reviews      |

## License

[Apache-2.0](LICENSE). The repositories the evaluations fetch keep their own licenses; see
[docs/data-sources.md](docs/data-sources.md).
