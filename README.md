# TRiage

**The agentic release gate for SAP.** TRiage reviews every transport, iFlow package and MTA before it
moves to the next system. Fourteen deterministic checks decide first; an AI reviewer on free open-weight
models can only add findings, and only with verified citations. Releases then run as durable workflows
with signed approvals and a tamper-evident audit trail.

> Status: under construction, phase by phase (see [the build log](docs/build-log.md)).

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

## Repository layout

| Path              | What it holds                                                                          |
| ----------------- | -------------------------------------------------------------------------------------- |
| `apps/`           | web (Next.js), api (Hono), worker (Temporal), mcp, cli, bridge, ml (FastAPI)           |
| `packages/core`   | the pure engine: checks, planner, simulator, merge rule, clean core, CPI and BTP rules |
| `packages/evals`  | scenario schema v2, loader, held-out tooling, eval harness                             |
| `packages/config` | env schemas and the local port map                                                     |
| `infra/`          | docker compose, Helm chart, OpenTofu, LiteLLM gateway config                           |
| `evals/`          | the sealed held-out set and eval run history                                           |
| `docs/`           | ADRs, gate policy, metrics, runbooks                                                   |

## License

Apache-2.0
