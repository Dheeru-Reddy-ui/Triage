# ADR-017: One router chooses the model; budgets are reserved before every call

- Status: accepted
- Date: 2026-12-15
- Refines: ADR-003 (LiteLLM gateway), ADR-004 (model roles)

## Context

ADR-003 split the work: LiteLLM routes, retries and caches, `packages/ai` owns policy. Building P3
showed that two components making routing decisions would conflict:

- A LiteLLM fallback can send a "trusted providers" workspace's code to a provider that may train on
  it, because LiteLLM doesn't know the data mode (D.7).
- LiteLLM's own retries spend budget `packages/ai` didn't reserve. OpenRouter counts failed attempts
  against its 50-a-day cap, and NVIDIA's 40-a-minute limit covers every model on the account.
- A model fallback decided inside the gateway is invisible to the trace, and the trace has to show
  which model answered and why the others didn't (D.6 point 10).

## Decision

1. **Only `packages/ai`'s router chooses a model.** It walks the role's chain from `roles.yaml` and
   records each step in the trace. It skips a model when:
   - the data mode forbids the provider;
   - it is from the reviewer's lab (when verifying);
   - it has no key;
   - it is a local model with no configured endpoint;
   - its breaker is open;
   - its budget is used up.

   Models the health watcher demoted go last.
2. **Budgets are reserved before every attempt, retries included.**
   - Budgets apply per account (NVIDIA 40 a minute, OpenRouter 20 a minute and 50 a day) and per role
     and model (`rpm`, `rpd`).
   - The router waits up to 2 s for a free slot. Beyond that it moves on.
   - Provider headers can only tighten a budget:
     - `Retry-After` or a remaining count of 0 pauses the model;
     - when the budget is account-wide, the whole account is paused, so the next model on the same key
       doesn't earn a second 429;
     - OpenRouter's `/api/v1/key` blocks the key until the next UTC day when its credit is gone.
3. **The gateway is a transport, not a router.**
   - When `LITELLM_URL` is set, calls on the shared keys go through LiteLLM, addressed as the role's
     model group (`reviewer`, `reviewer-2`, …) with `disable_fallbacks: true` and `num_retries: 0`.
   - Workspace keys (BYOK) and local models go straight to the provider.
   - `infra/gateway/litellm.yaml` is generated from `roles.yaml` (`pnpm ai:litellm`), and a test fails
     when the two disagree. The gateway's own fallbacks stay in the file for clients that call it
     directly.
4. **Breakers.**
   - A rejected key (401/403) opens the whole provider for 15 minutes.
   - Three server errors or timeouts open one model for 60 s, doubling after each failed trial call.
5. **Answers are validated.**
   - Each answer is checked against its zod schema, and a failing answer gets one repair turn.
   - Providers that support it also get the JSON schema in `response_format`. It is dropped and the
     call retried once if the provider rejects it with a 400.
6. **The cache key** is built from the role, the prompt's content hash, the provider, the model, the
   change ID and target-state hash, and the rendered prompt. The TTL is 7 days. A hit costs no budget.
7. **Offline floor.**
   - Without a router, or when every model fails, the deterministic gate decides alone and the
     explanation is filled from a template, with the banner "AI explanation unavailable, decision
     unaffected".
   - There is no router when `TRIAGE_AI_MODE=offline`, when no provider is configured, or (until P5)
     in replay and record mode.
8. **The injection screen is optional.**
   - `apps/ml` serves Prompt Guard 2 only when `PROMPT_GUARD_MODEL` names a model available locally.
     The model is gated behind Meta's community license, so accepting the license and downloading
     the model is the operator's step.
   - Without the model the service answers 503 and `packages/ai` uses its pattern screen. Either layer
     can flag text, and neither can clear what the other flagged.

## Consequences

- The router is tested against a stand-in for all five providers that enforces their published
  limits:
  - a key revoked mid-run falls back, and the switch shows in the trace;
  - a burst of 100 reviews sends 100 requests and gets no 429 (without the budget check: 310 requests,
    210 of them 429s);
  - a cache hit takes 0.12 ms at the median.
- The LiteLLM details that `packages/ai` relies on haven't been checked against a running gateway,
  because Docker isn't running on the build machine:
  - the request fields `disable_fallbacks` and `num_retries`;
  - the `llm_provider-` prefix on forwarded headers.

  The first compose run must confirm them.
- Budgets live in process memory. With more than one API or worker replica, budgets are per replica
  unless calls go through the gateway, which counts in Valkey. P18 (hardening) should move the
  windows into Valkey when scaling out.

## Alternatives considered

- **Let LiteLLM route and only check the mode beforehand.** The fallback target isn't known before the
  call, so the mode can't be checked for it.
- **Count budgets from provider headers alone.** A header arrives only after a call, and not every
  provider sends one. The first sign of an empty budget would then be the 429 this design avoids.
