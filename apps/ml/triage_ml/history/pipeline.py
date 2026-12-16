"""python -m triage_ml.history.pipeline --root <repo root> [--repos abapgit,ajson] [--maturity-days 180]

Builds set R (plan E.2) from the full-history ABAP clones in data/repos (data/sources.json, kind
abapgit):

1. Walk each repository oldest first with PyDriller, up to its pinned commit, keeping non-merge
   commits that change .abap files. Each commit's features are taken before it joins the history.
2. Find bug-fixing commits by message and blame the lines they delete at their parent (SZZ).
3. Label a commit bug-introducing when a fix blames it, clean otherwise. Leave out commits from
   bots, bulk imports (over 50 ABAP files) and each repository's last N days, whose bugs may not
   have been found yet.
4. Split by time across all repositories: oldest 60% train, next 20% calibration, newest 20% test.

Writes data/r/commits.jsonl (gitignored: it's derived data) and evals/published/r-summary.json.
Authors are kept only as salted hashes, for the experience features.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import re
import subprocess
import sys
import tempfile
import time
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path

from pydriller import ModificationType, Repository

from .features import FileChange, History, features, remember
from .szz import blame, is_bot, is_cosmetic, is_fix, useless_line

BULK_FILES = 50
# Tangled fixes (many files, or a rewrite of a whole file) blame far more than the defect: skip them.
TANGLED_FILES = 10
MAX_FIX_LINES = 200
# Generated sources (abap-openapi's test output) aren't written by people: no features, no blame.
GENERATED = re.compile(r"(^|/)(generated|gen)/", re.IGNORECASE)
SPLITS = (("train", 0.6), ("calibration", 0.8), ("test", 1.0))


@dataclass
class Commit:
    repo: str
    sha: str
    when: float
    author: str
    fix: bool
    cosmetic: bool
    bot: bool
    abap_files: int
    features: dict[str, float]
    blamed_by: set[str] = field(default_factory=set)


@dataclass
class FixTask:
    fix: str
    parent: str
    path: str
    lines: list[int]


def author_id(name: str) -> str:
    return "a_" + hashlib.sha256(f"triage-r|{name.strip().lower()}".encode()).hexdigest()[:12]


def walk(repo_id: str, path: str, to_commit: str) -> tuple[dict[str, Commit], list[FixTask], dict]:
    history = History()
    commits: dict[str, Commit] = {}
    tasks: list[FixTask] = []
    walked = 0
    repo = Repository(
        path, to_commit=to_commit, only_no_merge=True, only_modifications_with_file_types=[".abap"]
    )
    for c in repo.traverse_commits():
        walked += 1
        abap = [
            m
            for m in c.modified_files
            if (p := (m.new_path or m.old_path or "").replace("\\", "/")).endswith(".abap")
            and not GENERATED.search(p)
        ]
        if not abap:
            continue
        files = [
            FileChange(
                path=(m.new_path or m.old_path or "").replace("\\", "/"),
                added=m.added_lines,
                deleted=m.deleted_lines,
                lines_before=(m.source_code_before or "").count("\n"),
                is_new=m.change_type == ModificationType.ADD,
            )
            for m in abap
        ]
        when = c.author_date.timestamp()
        who = author_id(c.author.name or "")
        fix = is_fix(c.msg)
        feats = features(history, who, when, c.msg, files, fix)
        feats["hour"] = float(c.author_date.hour)  # the author's local hour
        commits[c.hash] = Commit(
            repo=repo_id,
            sha=c.hash,
            when=when,
            author=who,
            fix=fix,
            cosmetic=is_cosmetic(c.msg),
            bot=is_bot(c.author.name or ""),
            abap_files=len(abap),
            features=feats,
        )
        remember(history, who, when, files, fix)
        # SZZ input: lines a fix deletes or changes in code that existed before (not tests).
        if fix and c.parents and len(abap) <= TANGLED_FILES:
            for m in abap:
                old = (m.old_path or "").replace("\\", "/")
                if m.change_type not in (ModificationType.MODIFY, ModificationType.RENAME) or not old:
                    continue
                if ".testclasses." in old.lower():
                    continue
                lines = [n for n, text in m.diff_parsed["deleted"] if not useless_line(text)]
                if 0 < len(lines) <= MAX_FIX_LINES:
                    tasks.append(FixTask(fix=c.hash, parent=c.parents[0], path=old, lines=lines))
    return commits, tasks, {"walked": walked}


def szz(path: str, commits: dict[str, Commit], tasks: list[FixTask]) -> dict:
    # Cosmetic commits move lines without changing behaviour: blame looks through them.
    cosmetic = [sha for sha, c in commits.items() if c.cosmetic]
    with tempfile.NamedTemporaryFile("w", suffix=".revs", delete=False, encoding="utf-8") as f:
        f.write("\n".join(cosmetic) + "\n")
        ignore = f.name
    stats = Counter()
    try:
        for t in tasks:
            r = blame(path, t.parent, t.path, t.lines, ignore_revs_file=ignore)
            stats["lines_blamed"] += sum(r.lines_by_commit.values())
            stats["unblamable"] += r.unblamable
            for sha in r.lines_by_commit:
                target = commits.get(sha)
                if target is None:
                    stats["blamed_outside_set"] += 1
                    continue
                target.blamed_by.add(t.fix)
    finally:
        os.unlink(ignore)
    return dict(stats)


def auc(labels: list[int], scores: list[float]) -> float:
    """ROC-AUC as the probability a random positive outranks a random negative (ties count half)."""
    pos = [s for s, y in zip(scores, labels, strict=True) if y == 1]
    neg = [s for s, y in zip(scores, labels, strict=True) if y == 0]
    if not pos or not neg:
        return float("nan")
    ranked = sorted([(s, 1) for s in pos] + [(s, 0) for s in neg])
    rank_sum, i = 0.0, 0
    while i < len(ranked):
        j = i
        while j < len(ranked) and ranked[j][0] == ranked[i][0]:
            j += 1
        avg = (i + j + 1) / 2  # 1-based average rank of the tie group
        rank_sum += avg * sum(1 for k in range(i, j) if ranked[k][1] == 1)
        i = j
    return (rank_sum - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg))


# Pre-registered in docs/metrics.md: percentile bootstrap, 2,000 resamples, fixed seed.
BOOTSTRAP_RESAMPLES = 2000
BOOTSTRAP_SEED = 20261215


def bootstrap_auc(
    labels: list[int], scores: list[float], n: int = BOOTSTRAP_RESAMPLES, seed: int = BOOTSTRAP_SEED
) -> list[float]:
    rnd = random.Random(seed)
    idx = range(len(labels))
    values = []
    for _ in range(n):
        s = [rnd.choice(idx) for _ in idx]
        v = auc([labels[i] for i in s], [scores[i] for i in s])
        if not math.isnan(v):
            values.append(v)
    values.sort()
    return [values[int(0.025 * len(values))], values[int(0.975 * len(values)) - 1]] if values else []


def sanity_baseline(rows: list[dict]) -> dict:
    """A size-only baseline and a logistic regression on log features: is there signal in the labels?

    This checks the pipeline, it is not the risk model (P14).
    """
    train = [r for r in rows if r["split"] == "train"]
    test = [r for r in rows if r["split"] == "test"]
    y = [r["buggy"] for r in test]
    size = [r["features"]["la"] + r["features"]["ld"] for r in test]
    out: dict = {"size_only": {"auc": round(auc(y, size), 4), "ci95": bootstrap_auc(y, size)}}
    try:
        from sklearn.linear_model import LogisticRegression
        from sklearn.preprocessing import StandardScaler
    except ImportError:  # pragma: no cover - scikit-learn is optional here
        return out
    keys = sorted(train[0]["features"]) if train else []
    x = lambda rs: [[math.log1p(max(r["features"][k], 0.0)) for k in keys] for r in rs]  # noqa: E731
    scaler = StandardScaler().fit(x(train))
    model = LogisticRegression(max_iter=2000, class_weight="balanced")
    model.fit(scaler.transform(x(train)), [r["buggy"] for r in train])
    p = model.predict_proba(scaler.transform(x(test)))[:, 1].tolist()
    out["logistic_log_features"] = {"auc": round(auc(y, p), 4), "ci95": bootstrap_auc(y, p)}
    return out


def build(root: Path, repo_ids: list[str] | None, maturity_days: int) -> dict:
    sources = json.loads((root / "data" / "sources.json").read_text(encoding="utf-8"))["sources"]
    chosen = [s for s in sources if s["kind"] == "abapgit" and (not repo_ids or s["id"] in repo_ids)]
    all_commits: list[Commit] = []
    per_repo: dict[str, dict] = {}
    for s in chosen:
        path = str(root / "data" / "repos" / s["id"])
        t0 = time.time()
        commits, tasks, walk_stats = walk(s["id"], path, s["commit"])
        szz_stats = szz(path, commits, tasks)
        last = max((c.when for c in commits.values()), default=0.0)
        cutoff = last - maturity_days * 86_400
        excluded: Counter = Counter()
        kept: Counter = Counter()
        for c in commits.values():
            reason = (
                "bot"
                if c.bot
                else "bulk"
                if c.abap_files > BULK_FILES
                else "immature"
                if c.when > cutoff
                else ""
            )
            if reason:
                excluded[reason] += 1
                continue
            kept["labeled"] += 1
            kept["buggy"] += bool(c.blamed_by)
            all_commits.append(c)
        per_repo[s["id"]] = {
            "pinned": s["commit"],
            "commits_walked": walk_stats["walked"],
            "abap_commits": len(commits),
            "fix_commits": sum(c.fix for c in commits.values()),
            "fix_tasks": len(tasks),
            "cosmetic_commits_ignored_by_blame": sum(c.cosmetic for c in commits.values()),
            **szz_stats,
            "excluded": dict(excluded),
            "labeled": kept["labeled"],
            "buggy": kept["buggy"],
            "seconds": round(time.time() - t0, 1),
        }
        print(f"{s['id']}: {per_repo[s['id']]}", file=sys.stderr)

    all_commits.sort(key=lambda c: c.when)
    n = len(all_commits)
    rows = []
    for i, c in enumerate(all_commits):
        split = next(name for name, q in SPLITS if i < q * n)
        rows.append(
            {
                "repo": c.repo,
                "sha": c.sha,
                "date": time.strftime("%Y-%m-%d", time.gmtime(c.when)),
                "author": c.author,
                "split": split,
                "buggy": int(bool(c.blamed_by)),
                "fixed_by": sorted(c.blamed_by),
                "features": c.features,
            }
        )
    by_split = defaultdict(Counter)
    for r in rows:
        by_split[r["split"]]["commits"] += 1
        by_split[r["split"]]["buggy"] += r["buggy"]
    bounds = {
        name: [rs[0]["date"], rs[-1]["date"]]
        for name in ("train", "calibration", "test")
        if (rs := [r for r in rows if r["split"] == name])
    }
    summary = {
        "set": "R",
        "method": "PyDriller walk, message-based fix detection, SZZ blame at the parent with whitespace, "
        "comments and cosmetic commits ignored; generated sources and tangled fixes skipped; "
        "split by time 60/20/20 across repositories",
        "maturity_days": maturity_days,
        "bulk_files": BULK_FILES,
        "tangled_files": TANGLED_FILES,
        "max_fix_lines": MAX_FIX_LINES,
        "repos": per_repo,
        "commits": n,
        "buggy": sum(r["buggy"] for r in rows),
        "splits": {k: {**dict(v), "dates": bounds.get(k)} for k, v in by_split.items()},
        "sanity": sanity_baseline(rows) if n else {},
    }
    out = root / "data" / "r"
    out.mkdir(parents=True, exist_ok=True)
    with (out / "commits.jsonl").open("w", encoding="utf-8", newline="\n") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")
    stamp(summary, root)
    published = root / "evals" / "published"
    published.mkdir(parents=True, exist_ok=True)
    (published / "r-summary.json").write_text(
        json.dumps(summary, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    return summary


def code_revision(root: Path) -> dict:
    """The code that produced a summary: its commit, and whether the tree differed from it.

    Mirrors packages/evals/src/run/revision.ts: docs, notes, published reports and .claude/ don't count.
    """

    def git(*args: str) -> str:
        return subprocess.run(
            ["git", *args], cwd=root, capture_output=True, text=True, check=True
        ).stdout.strip()

    try:
        commit = git("rev-parse", "--short", "HEAD")
        changes = git(
            "status", "--porcelain", "--", ".", ":!docs", ":!evals/published", ":!evals/notes", ":!.claude"
        )
        return {"commit": commit, "dirty": bool(changes)}
    except (OSError, subprocess.CalledProcessError):
        return {"commit": "unknown", "dirty": True}


def stamp(summary: dict, root: Path) -> dict:
    """Date and code revision, as every published number carries (docs/metrics.md)."""
    summary["date"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    summary["code"] = code_revision(root)
    return summary


def resummarize(root: Path) -> dict:
    """Recomputes the sanity baselines from data/r/commits.jsonl without walking the history again."""
    rows = [
        json.loads(line)
        for line in (root / "data" / "r" / "commits.jsonl").read_text("utf-8").splitlines()
        if line
    ]
    path = root / "evals" / "published" / "r-summary.json"
    summary = json.loads(path.read_text("utf-8"))
    summary["sanity"] = sanity_baseline(rows) if rows else {}
    stamp(summary, root)
    path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8", newline="\n")
    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[4]))
    ap.add_argument("--repos", help="comma-separated source ids (default: every abapgit source)")
    ap.add_argument("--maturity-days", type=int, default=180)
    ap.add_argument(
        "--resummarize", action="store_true", help="only recompute the baselines from commits.jsonl"
    )
    a = ap.parse_args(argv)
    if a.resummarize:
        summary = resummarize(Path(a.root))
    else:
        summary = build(Path(a.root), a.repos.split(",") if a.repos else None, a.maturity_days)
    print(json.dumps({k: summary[k] for k in ("commits", "buggy", "splits", "sanity")}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
