# ADR-003: LiteLLM gateway, with roles and budgets owned by packages/ai

- Status: accepted
- Date: 2026-12-15

## Context

TRiage runs on free model tiers whose limits work differently: NVIDIA's limit (about 40 requests a
minute) is per account across all models, Groq's is per model, and OpenRouter counts failed attempts
against a 50-a-day cap. Workspaces may bring their own keys, and some must never send code to a
provider that may train on it.

## Decision

- In deployments, a LiteLLM proxy (`infra/gateway/litellm.yaml`) handles routing, fallbacks, retries
  and the response cache in Valkey.
- `packages/ai` owns everything that is policy: roles, the shared NVIDIA budget, the data-handling mode,
  the cross-lab rule and the quota tracker. Its model map is `infra/gateway/roles.yaml`.
- When no gateway is configured (local dev, CI, BYOK keys), `packages/ai` calls the providers' OpenAI-
  compatible endpoints directly through a small fetch-based client, so it can read each provider's
  rate-limit headers itself.

## Consequences

- Two config files describe the same models. A test (P3) fails when they disagree.
- Provider quirks live in one place, and the deterministic gate never depends on any of it.

## Alternatives considered

- The Vercel AI SDK alone: no budget or cache shared across processes.
- OpenRouter alone: its free cap is too small for evals.
- Hosted gateways: an extra account and a third party in the data path.
