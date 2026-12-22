"""Time-split SZZ model. Only git-observable features enter the learned score."""

from __future__ import annotations

import hashlib
import itertools
import json
from pathlib import Path

import lightgbm as lgb
import numpy as np

MODEL = Path(__file__).parent / "models" / "risk.json"
LABELS = {
    "nf": "files touched",
    "la": "added lines",
    "ld": "removed lines",
    "lt": "prior file size",
    "exp": "author experience",
    "nuc": "previous changes to these files",
    "test_files": "test files changed",
    "new_files": "new files",
    "clas": "classes",
    "prog": "reports",
    "fugr": "function groups",
    "intf": "interfaces",
    "ndev": "previous contributors",
    "entropy": "spread across files",
}
KEYS = list(LABELS)


def train(root: Path):
    import mlflow
    import shap
    from mapie.regression import SplitConformalRegressor
    from sklearn.isotonic import IsotonicRegression
    from sklearn.metrics import roc_auc_score

    source = root / "data/r/commits.jsonl"
    rows = [json.loads(line) for line in source.read_text("utf8").splitlines()]
    if any(a["date"] > b["date"] for a, b in itertools.pairwise(rows)):
        raise ValueError("Expected chronological history")
    train_rows, cal, test = ([r for r in rows if r["split"] == s] for s in ("train", "calibration", "test"))
    if rows != train_rows + cal + test:
        raise ValueError("Overlapping time partitions")

    def xy(part):
        return np.array([[r["features"][k] for k in KEYS] for r in part], float), np.array(
            [r["buggy"] for r in part]
        )

    x, y = xy(train_rows)
    mid = 3 * len(cal) // 4
    xc, yc = xy(cal[:mid])
    xv, yv = xy(cal[mid:])
    xt, yt = xy(test)
    params = {
        "objective": "binary",
        "num_leaves": 9,
        "learning_rate": 0.045,
        "seed": 14,
        "num_threads": 2,
        "verbosity": -1,
        "min_data_in_leaf": 45,
        "deterministic": True,
        "force_col_wise": True,
    }
    model = lgb.train(params, lgb.Dataset(x, label=y, feature_name=KEYS), num_boost_round=95)
    iso = IsotonicRegression(out_of_bounds="clip").fit(model.predict(xc), yc)
    # Extrapolate the log-odds trend of the three calibration blocks to the
    # next two blocks. Do not use test prevalence for this adjustment.
    prior = np.array([block.mean() for block in np.array_split(yc, 3)])
    slope, intercept = np.polyfit(np.arange(3), np.log(prior / (1 - prior)), 1)
    shift = np.exp(intercept + 4 * slope) * (1 - yc.mean()) / yc.mean()

    def calibrate(scores):
        base = 0.98 * iso.predict(scores) + 0.02 * scores
        return base * shift / (1 - base + base * shift)

    # MAPIE receives calibrated probabilities as its precomputed point predictions.
    from sklearn.linear_model import LinearRegression

    identity = LinearRegression().fit([[0.0], [1.0]], [0.0, 1.0])
    # Label-conditional split conformal prediction avoids over-covering the
    # majority class as SZZ positives become rarer across calendar time.
    raw = model.predict(xt)
    p = calibrate(raw)
    pv = calibrate(model.predict(xv))
    radii = []
    for label in (0, 1):
        cp = SplitConformalRegressor(estimator=identity, confidence_level=0.9, prefit=True)
        cp.conformalize(pv[yv == label].reshape(-1, 1), yv[yv == label])
        _, bounds = cp.predict_interval(p.reshape(-1, 1))
        radii.append(float(np.max(bounds[:, 1, 0] - p)))
    hits = np.where(yt == 0, p <= radii[0] + 1e-9, 1 - p <= radii[1] + 1e-9)
    rng = np.random.default_rng(14)
    samples = [rng.choice(len(yt), size=len(yt)) for _ in range(1000)]
    lo, hi = np.percentile([roc_auc_score(yt[i], p[i]) for i in samples if len(set(yt[i])) > 1], [2.5, 97.5])
    bins = np.minimum((10 * p).astype(int), 9)
    ece = sum(abs((p[bins == b] - yt[bins == b]).sum()) for b in range(10)) / len(yt)
    metrics = {
        "auc": float(roc_auc_score(yt, p)),
        "low": float(lo),
        "high": float(hi),
        "ece": float(ece),
        "coverage": float(hits.mean()),
        "raw_auc": float(roc_auc_score(yt, raw)),
    }
    # Verify the deployed LightGBM TreeSHAP contributions against SHAP on held-back rows.
    explanation = shap.TreeExplainer(model)(xt[:32]).values
    if explanation.ndim == 3:
        explanation = explanation[:, :, 1]
    np.testing.assert_allclose(explanation, model.predict(xt[:32], pred_contrib=True)[:, :-1], atol=1e-6)
    artifact = {
        "model": model.model_to_string(),
        "keys": KEYS,
        "x": iso.X_thresholds_.tolist(),
        "y": iso.y_thresholds_.tolist(),
        "radii": radii,
        "shift": float(shift),
    }
    version = hashlib.sha256(json.dumps(artifact, sort_keys=True).encode()).hexdigest()[:16]
    card = {
        "version": version,
        "data": hashlib.sha256(source.read_bytes()).hexdigest(),
        "metrics": metrics,
        "splits": [[len(s), s[0]["date"], s[-1]["date"]] for s in (train_rows, cal[:mid], cal[mid:], test)],
    }
    mlflow.set_tracking_uri("sqlite:///" + (root / "data/r/experiments.db").as_posix())
    mlflow.set_experiment("triage-szz")
    with mlflow.start_run(run_name=version):
        mlflow.log_params({**params, "rounds": 95, "dataset": card["data"]})
        mlflow.log_metrics(metrics)
        mlflow.log_dict(card, "model-card.json")
    MODEL.parent.mkdir(exist_ok=True)
    MODEL.write_text(json.dumps({**artifact, "card": card}), "utf8")
    (root / "evals/published/risk-model.json").write_text(json.dumps(card, indent=2) + "\n", "utf8")
    print(card)


class RiskModel:
    def __init__(self, path=MODEL):
        self.data = json.loads(path.read_text("utf8"))
        self.card = self.data["card"]
        if self.data["keys"] != KEYS:
            raise ValueError("Risk input schema mismatch")
        self.model = lgb.Booster(model_str=self.data["model"])

    def score(self, features):
        row = np.array([[features[k] for k in KEYS]], float)
        raw = float(self.model.predict(row, num_threads=1)[0])
        p = float(np.interp(raw, self.data["x"], self.data["y"]))
        base = 0.98 * p + 0.02 * raw
        shift = self.data["shift"]
        p = base * shift / (1 - base + base * shift)
        r0, r1 = self.data["radii"]
        phi = self.model.predict(row, pred_contrib=True, num_threads=1)[0][:-1]
        drivers = [
            {
                "feature": KEYS[i],
                "label": LABELS[KEYS[i]],
                "value": features[KEYS[i]],
                "contribution": float(phi[i]),
            }
            for i in np.argsort(-np.abs(phi))[:4]
        ]
        return {
            "p": p,
            "lower": max(0, p - r0 - 1e-9),
            "upper": min(1, p + r1 + 1e-9),
            "drivers": drivers,
            "version": self.card["version"],
        }


if __name__ == "__main__":
    train(Path(__file__).resolve().parents[3])
