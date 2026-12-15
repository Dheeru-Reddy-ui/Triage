# ADR-010: Evaluation policy: pre-registration, sealed held-out set, CI gates

- Status: accepted
- Date: 2026-12-15

## Decision

- Gate policy v1 (`docs/gate-policy.md`) and the metric definitions (`docs/metrics.md`) were frozen
  before any engine code. Changing either needs a new version and an ADR.
- The held-out set H (120 cases) was written against policy v1, validated, encrypted with age and
  committed with its hashes before any engine code. It opens once, at launch, against a committed
  engine (`OPENED.json` refuses a second run).
- Development sets: G (golden, 150 hand-written), M (1,200 mutations), A (80 adversarial), R (replayed
  real history) and L (live, P17). Only G, M and A gate pull requests.
- Statistics: Wilson intervals for rates, bootstrap intervals (2,000 resamples, fixed seed) for
  differences, exact McNemar for paired model comparisons, Cohen's kappa for the LLM judge against
  human labels.
- Reports show per-class results, confidence intervals and every failure, not only the headline.

## Known limitation

The same builder wrote H and the engine. Sealing prevents tuning against H's content; it can't erase
the author's knowledge of the designs. H measures regression against fixed labels; L and cases written
by other people are the blind tests.
