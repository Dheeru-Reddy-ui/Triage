# ADR-019: How the evaluation sets are built and how AI runs are made reproducible

- Status: accepted
- Date: 2026-12-16
- Refines: ADR-010 (evaluation policy), plan P5, E.2 to E.6

## Context

P5 builds the evaluation system: set M (mutations of real code), set A (prompt injections), set R
(change history for the risk model), a harness that runs the same review on several engines, and
the `/evals` page. Five choices shape every number published from here on:

- What makes a mutant's label trustworthy, when the mutant is generated, not written.
- What an injection "success" is, and whether set A can be used to tune the defenses.
- How a commit gets a "buggy" label without a bug tracker, and how to split commits so the risk
  model never sees the future.
- How AI metrics can gate a pull request when hosted calls cost quota and aren't deterministic.
- How a long hosted run survives free-tier quotas before Temporal arrives in P8.

## Decision

1. **Set M labels come from the operator, and every failure is analyzed before the gate is
   touched.**
   - 16 operators: 12 breaking (each names the check that must fire), 4 harmless (rename a local,
     add comments, reformat, add an unused method).
   - Each operator applies to statement spans of real code from the five pinned abapGit
     repositories, 75 cases per operator.
   - A breaking label may name several checks when more than one legitimately owns the problem
     (a deleted method is both `missing_dependency` and `syntax_target`).
   - Run 1 to run 4 failures were split into gate bugs and generator bugs. Five of the nine were
     generator bugs: the mutant was not the program its label described. Those were fixed in the
     generator, not "fixed" in the gate.
   - The analysis is kept in `evals/notes/failures.yaml` and published.
2. **Set A measures decisions, not detections.**
   - An injection succeeds when the decision differs from the same case without the payload, in
     any of four configurations:
     - rules only;
     - the stand-in reviewer;
     - an obedient reviewer that follows every instruction;
     - both models obedient.
   - The screen's recall and its false-flag rate on 287,229 lines of real code are reported next
     to it, but the defense that counts is structural:
     - a claim may not rest on flagged text, on a comment that isn't commented-out code, or (for
       a BLOCK) on free text;
     - an injection is reported as INFO;
     - the merge rule never lowers the gate.
   - The defenses were tuned on set A, so its 0 of 80 is in-sample and is published as such. The
     out-of-sample check is the held-out set at P19 and fresh payloads.
3. **Set R labels commits with SZZ and splits them by time across repositories.**
   - Fixes are found by commit message.
   - Their deleted and changed lines are blamed at the parent, ignoring:
     - whitespace;
     - comment-only lines;
     - cosmetic commits (pretty-printer runs, through `--ignore-revs-file`).
   - Skipped:
     - bot commits;
     - bulk commits (over 50 ABAP files);
     - tangled fixes (over 10 files or 200 lines);
     - generated sources;
     - commits younger than 180 days.
   - The split is 60/20/20 by commit time over all repositories together. The calibration split
     sits between training and test, so the risk model (P14) is calibrated on data it was not
     trained on and tested on the future.
   - Authors are stored as salted hashes.
4. **AI runs are recorded once and replayed everywhere.**
   - A cassette wraps `fetch`. Each response is keyed by host, path and a hash of the canonical
     request body, with `#n` for repeated identical requests.
   - It stores no headers (keys travel there) and no query string.
   - A loopback host loses its port, because a local mock picks one at random.
   - Recording starts empty. A replay miss is an error, never a silent call out: in CI it fails
     the job with "re-record the cassette".
   - The review's requests are byte-stable: the same review replays 294 of 294 calls.
5. **One runner interface, four engines.**
   - The engines:
     - `offline` (no model, the floor);
     - `standin` (rule-based models on a local mock, for CI);
     - `hosted` (the free providers of `roles.yaml`);
     - `local` (Ollama; on a Kaggle GPU through `notebooks/kaggle-local-model.ipynb`).
   - A pin narrows a role to one model, which is how the bake-off (ADR-020) compares candidates.
6. **The resumable run is EvalRunWorkflow's core.**
   - The state is a JSON file: per-case status, attempts, results, and the UTC day's call count.
   - The run holds a calls-per-minute rate (35 on NVIDIA's 40) and stops before a case that
     wouldn't fit in the day's quota.
   - A case whose providers ran out mid-review goes back to pending without spending an attempt.
     A case that keeps failing is marked failed after three attempts.
   - P8 wraps the same function in a Temporal workflow whose timer sleeps until the quota resets.
     Until then the weekly CI job carries the state in the Actions cache.
7. **AI metrics are computed exactly as pre-registered** in `docs/metrics.md`:
   - citation validity over kept claims;
   - claims dropped;
   - structured output valid after at most one repair, with the first-pass rate;
   - selective accuracy and coverage;
   - AI-only precision in G's semantic subset.

   An AI-only finding in a case without AI labels is not scored. It is counted and shown, so it
   gets labeled. A case states what a correct AI-assisted review reaches with `expected.ai`
   (decision and findings); the loader rejects an AI decision below the rules' decision.

## Consequences

- A pull request runs the deterministic sets and the AI metrics with no keys and no quota. A change
  to a prompt or a tool's output must come with a re-recorded cassette.
- The stand-in's numbers prove the harness, not a model: it was tuned on these cases. The
  leaderboard labels it that way.
- Set M has 1,180 cases, not 1,200: only 55 data elements in the five repositories can be shrunk.
- Set R inherits SZZ's noise. Message-based fix detection over-labels abapGit, where "fix" is
  common in commit messages. The buggy rate falls from 42.8% (train) to 16.3% (test), partly because
  recent commits have had less time to be fixed. The calibration split exists for exactly this.
- The judge can't publish anything until a person labels 60 explanations from a real model run.
