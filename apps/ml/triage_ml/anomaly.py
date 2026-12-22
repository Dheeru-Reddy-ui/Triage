"""Hourly program signals. Fit the seasonal baseline only on pre-deployment observations."""

from __future__ import annotations

import argparse
import json
import random
from datetime import UTC, datetime, timedelta
from math import cos, pi
from statistics import median

from statsmodels.tsa.seasonal import STL


def generate(seed: int = 42, spike: int = 28) -> list[int]:
    """One week of hourly counts and six hours after an import."""
    rng = random.Random(seed)
    series = [max(0, round(4 + 3 * cos((i % 24 - 13) * pi / 12) + rng.gauss(0, 0.65))) for i in range(174)]
    series[-1] += spike
    return series


def analyze(values: list[int], deployments: list[int]) -> dict:
    """Each offset marks the first bucket containing a deploy. Keep distinct comparison windows."""
    results = []
    for offset in sorted(set(deployments)) or [len(values) - 1]:
        if not 72 <= offset < len(values):
            continue
        fit = STL(values[:offset], period=24, robust=True).fit()
        center = median(fit.resid)
        scale = max(1.0, 1.4826 * median(abs(float(x) - center) for x in fit.resid))
        trend = median(fit.trend[-12:])
        before = values[offset - 6 : offset]
        after = values[offset : min(offset + 24, len(values))]
        expected = [max(0, trend + fit.seasonal[offset - 24 + i] + center) for i in range(len(after))]
        scores = [(v - e) / scale for v, e in zip(after, expected, strict=True)]
        i = max(range(len(scores)), key=scores.__getitem__)
        results.append(
            {
                "offset": offset,
                "peak": offset + i,
                "expected": round(float(expected[i]), 2),
                "observed": after[i],
                "z": round(float(scores[i]), 2),
                "before": round(sum(before) / len(before), 2),
                "after": round(sum(after) / len(after), 2),
            }
        )
    best = max(results, key=lambda w: w["z"], default=None)
    return {
        "windows": results,
        "peak": best,
        "anomaly": bool(best and best["z"] >= 5 and best["observed"] >= 8),
    }


def signal_batch(kind: str, program: str, system: str, end: datetime, seed: int = 42, spike: int = 28):
    if kind not in {"ST22", "SM21"} or end.tzinfo is None or not 0 <= spike <= 999900:
        raise ValueError("Expected ST22 or SM21, a timezone-aware end and a bounded spike")
    counts = generate(seed, spike)
    start = end.astimezone(UTC).replace(minute=0, second=0, microsecond=0) - timedelta(hours=len(counts) - 1)
    return {
        "program": program,
        "system": system,
        "kind": kind,
        "start": start.isoformat().replace("+00:00", "Z"),
        "counts": counts,
        **({"code": "COMPUTE_BCD_OVERFLOW", "line": 14} if kind == "ST22" else {"code": "UPDATE_TERMINATED"}),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Print a synthetic POST /v1/signals payload")
    parser.add_argument("--kind", choices=("ST22", "SM21"), default="ST22")
    parser.add_argument("--program", default="ZR_SD_PRICING")
    parser.add_argument("--system", default="K4P")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--spike", type=int, default=28)
    args = parser.parse_args()
    print(
        json.dumps(
            signal_batch(args.kind, args.program, args.system, datetime.now(UTC), args.seed, args.spike)
        )
    )
