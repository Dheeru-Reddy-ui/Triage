# ADR-020: Model bake-off: protocol now, assignment once it runs

- Status: proposed (provisional assignment in force until the bake-off runs)
- Date: 2026-12-16
- Refines: ADR-004 (model roles), ADR-017 (AI router), plan P5

## Context

Plan P5 ends with a bake-off of the free models and an ADR that names a model for every role. The
candidates:

- GLM-5.3;
- Kimi K3.1 Pro;
- DeepSeek V4.1 Flash;
- gpt-oss-120b;
- Qwen3.8-27B;
- the local Qwen4-35B-A3B.

The bake-off needs provider keys, which this build doesn't have yet. The harness it needs exists:
runners with per-role pins, cassettes, the resumable quota-aware run (ADR-019).

## Decision

1. **Protocol.**
   - Every reviewer candidate runs the full review over set G's gate cases, pinned as the only
     reviewer, recorded to its own cassette:
     `pnpm evals:ai --runner hosted --pin reviewer=<provider:model> --cassette record --state evals/runs/state-<model>.json`.
   - The local model runs through the Kaggle notebook.
   - The verifier and judge candidates are scored on the reviewer runs' claims with the
     cross-lab rule in force.
   - Pairs of candidates are compared with McNemar's exact test on paired decisions, which
     `/evals` shows.
2. **Decision rule, in order.**
   - A candidate must reach:
     - 99% selective accuracy at 90% coverage or more;
     - 100% structured output after one repair;
     - 100% citation validity;
     - no lowered decision.
   - Among those, the best AI-only precision on G's semantic subset wins.
   - A difference McNemar doesn't call significant (p ≥ 0.05) is a tie, broken by fewer
     needs-a-human results, then by free quota headroom (requests a day at the role's call
     rate), then by p95 latency.
   - The verifier must be from a lab other than the winning reviewer's. The judge must be from
     a third lab and reach Cohen's kappa 0.8 against the human labels.
3. **Provisional assignment** until the bake-off runs: the order in `infra/gateway/roles.yaml`.

   | Role     | First choice                 | Fallbacks                                                   |
   | -------- | ---------------------------- | ----------------------------------------------------------- |
   | reviewer | GLM-5.3 (NVIDIA)             | DeepSeek V4.1 Flash, gpt-oss-120b, Qwen3.8-27B, local Qwen4 |
   | verifier | Kimi K3.1 Pro (NVIDIA)       | gpt-oss-120b (Groq)                                         |
   | reasoner | Kimi K3.1 Pro (NVIDIA)       | GLM-5.3                                                     |
   | judge    | DeepSeek V4.1 Flash (NVIDIA) | Nemotron 3 Ultra (OpenRouter)                               |
   | local    | Qwen4-35B-A3B (Ollama)       | none                                                        |

## Consequences

- Nothing on `/evals` claims a model's quality yet. The leaderboard shows the offline floor and the
  stand-in, labeled as a harness check.
- Running the bake-off is one command per candidate once keys are in a local `.env`. The weekly CI
  job runs the first choice when the `NVIDIA_API_KEY` secret is set.
- When the bake-off runs, this ADR is updated with the numbers and moves to accepted. If a
  provisional choice loses, `roles.yaml` changes, not code (ADR-004).
- G's semantic subset holds one labeled case today. AI-only precision needs a few dozen before the
  rule's last criterion means anything. Growing it is part of running the bake-off.
