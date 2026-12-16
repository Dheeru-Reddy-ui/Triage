# ADR-018: The review agent speaks a JSON protocol and may cite only what it was shown

- Status: accepted
- Date: 2026-12-15
- Refines: ADR-017 (AI router), plan D.6

## Context

P4 turns the single-prompt reviewer of P3 into an agent that investigates with tools. Four
choices are hard to reverse, because the evals, the cache and the UI all build on them:

- **How tools are called.** The free providers differ in native tool calling. NVIDIA's endpoints,
  Groq and Ollama all accept OpenAI-style `tools`, but argument formats, parallel calls and
  streaming of tool calls vary by model, and some open-weight models emit tool calls as plain text.
  A fallback in the middle of a review would then change protocols.
- **What a citation may point at.** D.6 point 2 says the agent sees only line-numbered slices from
  read-only tools. Point 4 says the validator re-reads the cited text. Neither says what "re-read"
  means without a second model.
- **When the verifier runs**, and what happens when it can't.
- **Where retrieval lives** before the database exists (P6).

## Decision

1. **A JSON protocol instead of native tool calling.** Each step the model replies with one object:
   `{"type": "tool", "tool": ..., "input": {...}}` or `{"type": "answer", "answer": {...}}`. It is
   validated with zod like every other answer (one repair turn, then the next model). On the last
   of at most 8 steps, only an answer is accepted. Every step goes through the router, so budgets,
   breakers, fallbacks and the cache apply per step. A replay of the same review hits the cache at
   every step, because the key covers the whole conversation plus the target-state hash.
2. **Evidence is what the tools showed.**
   - Every tool result gets an ID (`diff.1`, `get_source.2`) that can be cited as `tool:<id>`.
   - Every line of the version under review that a tool returned is logged as shown.
   - A line citation holds only if:
     - the object is in the change;
     - the lines exist;
     - every cited line was shown;
     - when the claim names code, at least one of those names appears in the cited text, give or
       take two lines.

     The names a claim makes are its identifiers, quoted snippets, decimals and numbers of three
     or more digits.
   - Claims with no citation that holds are dropped and counted. Citations that fail are removed
     from the claims that stay.
3. **Dropped claims never raise the decision.** A proposed BLOCK keeps every citation it made for
   the merge rule. So a BLOCK resting on an unsupported citation becomes WARN plus "needs human" and
   is visible, instead of disappearing. The verifier is not called then, because the outcome can't
   change.
4. **The verifier must come from another lab than every model that answered a step.** The check
   covers each step's model, not just the last one, because a fallback mid-review changes the
   reviewer's lab. If no such verifier can answer, the block counts as unconfirmed (WARN, needs
   human). At most 3 BLOCK claims are checked; more count as unconfirmed.
5. **Abstention below a confidence of 0.5** until P5 calibrates the threshold on eval data. An
   abstaining AI raises nothing. A human looks unless the rules already block.
6. **The injection screen locates, but never decides.**
   - The pattern screen runs per line, so a flag has a location.
   - Prompt Guard 2 runs over each whole text when apps/ml has it.
   - Flags are shown to the agent and the UI.
   - The decision is untouched. A model that obeys an injected "approve" can't lower the rules'
     decision anyway.
7. **Retrieval is an interface with an in-memory implementation.**
   - Chunks follow the code's structure: one METHOD, FORM, FUNCTION or MODULE each, the rest in
     windows of 60 lines.
   - BM25 handles exact identifiers.
   - A dense leg (Qwen3-Embedding) and a cross-encoder rerank (Qwen3-Reranker) join through
     reciprocal rank fusion when apps/ml serves them.
   - pgvector with Postgres full-text search replaces the in-memory index behind the same
     `Retriever` interface in P6.
8. **A rule-based stand-in model for keyless demos and UI tests** (`TRIAGE_AI_STANDIN=1`, API
   only). It runs the real pipeline: router, tools, validator, verifier and merge. It is labeled
   `standin` in every trace and on the screen, and it is never the default.
9. **Every step and every verifier call carries the workspace's data mode (D.7).** A caller that
   names none gets `trusted`: only providers whose terms rule out training. The API passes
   `public` while it serves only the seeded demo, which is open-source-style sample code; P6 gives
   each workspace its own mode.

## Consequences

- Any OpenAI-compatible model can be the reviewer, and a fallback mid-review keeps the protocol.
  The cost is more output tokens than native tool calls. Models that are worse at following a
  format get more repair turns, and the bake-off in P5 measures tool-call validity per model.
- The text check is a heuristic. It catches citations to the wrong line and claims about code that
  isn't there. It can't tell whether prose without code names is true; the cross-lab verifier
  covers that for blocks.
- Without keys the product still works end to end: the gate decides with a templated explanation.
  With the stand-in, the screens can be built and tested.
- Not verified yet:
  - the review on GLM-5.3 within 30 s, and the 0.5 threshold, both of which need real keys;
  - the Qwen3 embedding and reranker loaders, whose model downloads await approval.
