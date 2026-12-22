# Change risk model 31d29cd7fca4a1da

Use this score to prioritize human review of ABAP changes. The outcome is a historical commit later implicated by an SZZ bug-fix trace. It does not establish an SAP outage probability. Do not use this score to authorize imports, initiate rollback, or rate employees.

## Results

| Measure | Result | Plan target |
|---|---:|---:|
| ROC AUC | 0.7551 | ≥ 0.75 |
| 95% AUC interval | 0.7186–0.7907 | report |
| Expected calibration error | 0.0361 | ≤ 0.05 |
| Binary outcome coverage | 89.28% | 88–92% |

The evaluation window has 1,166 commits including 190 positives. The AUC interval uses 1,000 seeded row bootstrap samples. Correlated commits and repository effects can make it too narrow. ECE weights absolute calibration gaps in ten equal-width bins by population. Coverage measures how often the binary outcome falls inside the displayed bounds. It does not measure uncertainty in the estimated probability.

**Validation status** The same evaluation window was inspected across three iterations of calibration and conformal prediction. Treat these results as development evidence. The AUC interval includes values below the target. Freeze the model and validate prospectively on independent deployments before using it in production decisions. The project's sealed evaluation remains separate.

## Training and operation

Set R contains 5,832 chronological ABAP Git commits from five repositories. The [machine-readable card](risk-model.json) records the input SHA-256 and split boundaries. The first 3,500 rows fit 95 LightGBM trees. The next 874 fit isotonic regression blended with 2% raw scores to preserve ordering. A prior shift extrapolates the log odds of three calibration blocks to account for a declining positive rate. The next 292 rows calibrate MAPIE split conformal residuals separately for each outcome at a nominal 90%. Evaluation spans April 6, 2023 through June 17, 2026.

The model uses file count, lines added and deleted, prior size, change entropy, new and test files, class, report, function group and interface counts, author experience, prior contributors and changes to affected files. Transport objects approximate files at inference. Dictionary changes, critical objects, dependency depth, clean-core level, test mapping and elapsed time to production appear separately because Set R lacks these SAP measurements. A mapped test is not proof of execution. The four largest absolute TreeSHAP contributions explain the raw log odds. Calibration changes their scale. Training checks native contributions against SHAP on 32 examples.

SZZ misses unlinked fixes and may misattribute refactors. Recent commits have shorter follow-up. Changes in defect prevalence, repository mix or release cadence can invalidate the calibration trend and coverage. Track feature distributions and delayed outcomes per system. Refit and independently validate if calibration or coverage leaves the ranges above. Fall back to deterministic review if service health fails.

With Set R at `data/r/commits.jsonl`, install the `r` extra and run `python -m triage_ml.risk` from `apps/ml`. This replaces the model and JSON report. [Training and inference](../../apps/ml/triage_ml/risk.py) log parameters, metrics and the card to the local MLflow experiment `triage-szz` at `data/r/experiments.db`. Ship the matching reviewed [artifact](../../apps/ml/triage_ml/models/risk.json) with the ML image.
