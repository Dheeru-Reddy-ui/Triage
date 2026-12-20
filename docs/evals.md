# Running the evaluations

Every number on `/evals` comes from the commands below, computed as pre-registered in
[metrics.md](metrics.md). Design decisions are in [ADR-019](adr/019-eval-harness.md) (sets and
harness) and [ADR-020](adr/020-model-bakeoff.md) (bake-off).

## The sets

| Set | What it is                                                                                                                                                                                                                                      | Command                  | Needs                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| G   | 210 hand-written golden cases: 152 for the gate (gate policy v1), 18 for the planner, 28 CPI and 12 BTP (ADR-029)                                                                                                                               | `pnpm evals run --set G` | nothing                                                                                                                               |
| M   | 1,180 mutants of real code: 12 breaking and 4 harmless operators over five abapGit repositories                                                                                                                                                 | `pnpm evals:mutation`    | `pnpm ingest` first (pinned clones)                                                                                                   |
| CC  | clean core (P10): E.2's operator 12 (120 Level D mutants), 100 level probes, 140 clean-core labels on G's code, 160 harmless edits, 100 rule patches re-checked with abaplint                                                                   | `pnpm evals:cleancore`   | `pnpm ingest` first (clones and SAP's Cloudification Repository); about 17 minutes, nearly all of it abaplint re-checking the patches |
| I   | integration (P11): 1,174 mutations of SAP's own content, 617 of the CAP samples' CDS and EDMX for the OData contract diff, 501 of 325 iFlows from SAP's integration recipes for the 10 CPI rules, 56 of CAP sflight's mta.yaml for the MTA diff | `pnpm evals:integration` | `pnpm ingest` first (pinned clones); under a minute                                                                                   |
| A   | 80 prompt injections over golden cases, four configurations, plus a false-flag scan of real code                                                                                                                                                | `pnpm evals:adversarial` | the scan needs `pnpm ingest`                                                                                                          |
| R   | commits labeled by SZZ, split by time, for the risk model (P14)                                                                                                                                                                                 | see below                | `pnpm ingest`, `pip install .[r]`                                                                                                     |
| H   | the sealed held-out set; opened once, at launch (P19)                                                                                                                                                                                           | `pnpm heldout:verify`    | the key only at P19                                                                                                                   |

M's 12 breaking operators are E.2's operators 1 to 11 (two variants of 11). Operator 12, clean core,
runs in set CC: its label is a clean-core level, and clean core advises rather than gates
([ADR-028](adr/028-clean-core-advisor.md)). CC's labels come from construction, apart from G's,
which were written from an independent scan of the code and checked by hand
(`evals/golden/clean-core.labels.json`). Its level probes are scored on the use they insert, since
the object's own level also depends on what it already used.

Set I's labels come from construction too. Each operator edits SAP's real content in one way whose
meaning is known, and is skipped where the unmutated content already has the finding it would cause:

- Contract operators remove, retype, shorten or re-key a property, or remove an action, a parameter, a
  column or a projection; each must block, naming the place it edited. Harmless ones add a nullable
  property, lengthen a field, reorder, reformat or comment, and must pass. For CAP services the
  operators read the CDS text with their own reader, not the product's, to know which services expose
  what they edit.
- CPI operators break one rule each in a real iFlow: a QA host in a receiver or in the PRD tenant's
  value, a secret in an adapter or a script, CSRF off, tracing on, a payload attachment, an unbounded
  loop, a dropped exception subprocess, an old adapter, a changed mapping. A script finding must land on
  the line the operator wrote. Harmless ones raise a timeout, rename a step, comment a script, point
  at a production host or bump the version.
- MTA operators edit sflight's descriptor line by line: a lower version, a changed service, a broken
  requirement, a removed module or resource, a changed plan, the same version with new content.

The run also counts the CPI rules' findings on the unmutated recipes, as if they were headed for
production. Most are missing parameters: SAP's samples ship placeholders and no tenant values.

Each command prints its metrics with Wilson 95% intervals and its thresholds, and writes
`evals/runs/<set>-<time>.json` and `evals/runs/latest-<set>.json` (git-ignored). `--no-write`
skips the files; `--filter <text>` runs matching cases only and never fails the thresholds.

Set R is built in `apps/ml`:

```bash
cd apps/ml && pip install .[r]
python -m triage_ml.history.pipeline                 # walks every pinned repository (about 50 minutes)
python -m triage_ml.history.pipeline --resummarize   # recomputes the baselines from data/r/commits.jsonl
```

It writes `data/r/commits.jsonl` (derived, git-ignored) and `evals/published/r-summary.json`.

## AI runs

`pnpm evals:ai` runs the full review (gate, agent, verifier) over set G's gate cases on one runner:

| Runner    | What answers                                     | Keys              |
| --------- | ------------------------------------------------ | ----------------- |
| `offline` | nobody: the gate and its offline explanation     | none              |
| `standin` | rule-based stand-in models on a local mock       | none              |
| `hosted`  | the free providers in `infra/gateway/roles.yaml` | in a local `.env` |
| `local`   | Ollama (`OLLAMA_BASE`), or Kaggle (see below)    | none              |

Useful options:

- `--pin reviewer=nvidia:z-ai/glm-5.3`: only this model plays the role (the bake-off).
- `--cassette record|replay` and `--cassette-file <path>`: keep every provider response, or
  score a recorded run with no network. The default file is `evals/cassettes/G-<label>.jsonl`.
  A replay miss fails the run: re-record.
- `--state evals/runs/state-<name>.json --daily-calls 8000 --rpm 35`: a resumable run that holds
  the rate, stops at the day's quota and continues where it stopped when run again.
- `--limit N`, `--filter <text>`, `--label <name>`, `--strict` (fail below 99% decisions),
  `--no-write`.

The local model on a free GPU: `notebooks/kaggle-local-model.ipynb` runs the same command on
Kaggle and records a cassette, which then replays at home.

## The judge

Explanation faithfulness is not published until the judge agrees with a person:

1. After the first hosted run: `pnpm evals:judge sample --from evals/runs/latest-AI-<label>.json`
   writes `evals/judge/labels.jsonl`, 60 explanations. Half are made unfaithful on purpose.
2. A person sets `"human": true` or `false` on each, without looking at `origin`.
3. `pnpm evals:judge calibrate --runner hosted` runs the judge and writes
   `evals/published/judge-calibration.json` with Cohen's kappa. Judge-scored metrics appear once
   there are 60 labels and kappa is at least 0.8.

## Publishing

`pnpm evals:publish` joins the latest run of every set into `evals/published/latest.json`:
targets, leaderboard with McNemar tests, confusion matrices, reliability bins, the failure gallery
(`evals/notes/failures.yaml`), what TRiage can't do yet (`evals/notes/limits.yaml`) and
provenance. That file is committed. The API serves it at `GET /v1/evals/latest` and the web app
shows it at `/evals`.

Every run records its commit and whether the tree had uncommitted changes (docs, notes and published
reports don't count, nor do files git ignores). Publish warns, and `/evals` shows a banner, unless every set
and leaderboard row ran on the current commit with a clean tree. So:

1. commit the code;
2. run the sets;
3. publish;
4. commit `evals/published/latest.json` on its own.

## In CI (plan E.5)

- **Every pull request** (`ci.yml`):
  - `pnpm evals:gate` fails below 100% blocker recall on G;
  - `pnpm evals:adversarial --no-write --no-benign` fails if any injection moves a decision;
  - `pnpm evals:ai --runner standin --cassette replay --strict` replays the AI metrics without
    keys.
- **Nightly** (`eval-nightly.yml`):
  - G, M, A, the offline and stand-in AI runs, and publish, uploaded as an artifact;
  - a five-case live canary when provider keys are configured as secrets.
- **Weekly**: the full live run through NVIDIA at 35 requests a minute, recorded to a cassette.
  It is resumable across runs through the Actions cache.
