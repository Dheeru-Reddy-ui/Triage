"""Just-in-time defect features (Kamei et al. 2013), computed from the history before each commit.

Every value is known when the commit is made, so a model trained on them can score a transport
before it's imported. Commits must be fed oldest first.
"""

from __future__ import annotations

import math
import posixpath
from collections import defaultdict
from dataclasses import dataclass, field

DAY = 86_400.0

# abapGit file names: <object>.<type>[.<part>].abap, e.g. zcl_x.clas.testclasses.abap.
OBJECT_TYPES = ("clas", "intf", "prog", "fugr", "tabl", "dtel", "doma", "ttyp", "enho", "ddls", "bdef")


@dataclass
class FileChange:
    path: str
    added: int
    deleted: int
    lines_before: int
    is_new: bool


@dataclass
class History:
    """What earlier commits left behind, per file and per author."""

    last_touch: dict[str, float] = field(default_factory=dict)
    changes: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    fixes: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    devs: dict[str, set[str]] = field(default_factory=lambda: defaultdict(set))
    author_times: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))
    author_subsystems: dict[str, dict[str, int]] = field(
        default_factory=lambda: defaultdict(lambda: defaultdict(int))
    )


def subsystem(path: str) -> str:
    """The first two directories, e.g. src/objects: abapGit repos keep their packages there."""
    parts = path.split("/")[:-1]
    return "/".join(parts[:2]) if parts else "."


def object_type(path: str) -> str | None:
    pieces = posixpath.basename(path).lower().split(".")
    return pieces[1] if len(pieces) >= 3 and pieces[1] in OBJECT_TYPES else None


def entropy(sizes: list[int]) -> float:
    """Normalized entropy of the changed lines over files: 0 for one file, 1 for an even spread."""
    total = sum(sizes)
    if total == 0 or len(sizes) < 2:
        return 0.0
    h = -sum((s / total) * math.log2(s / total) for s in sizes if s > 0)
    return h / math.log2(len(sizes))


def features(
    history: History, author: str, when: float, message: str, files: list[FileChange], fix: bool
) -> dict[str, float]:
    """Kamei's 14 features plus ABAP object mix and message shape, for one commit."""
    paths = [f.path for f in files]
    subs = {subsystem(p) for p in paths}
    dirs = {posixpath.dirname(p) for p in paths}
    la = sum(f.added for f in files)
    ld = sum(f.deleted for f in files)
    lt = sum(f.lines_before for f in files) / max(len(files), 1)
    prior = [p for p in paths if p in history.last_touch]
    age = sum((when - history.last_touch[p]) / DAY for p in prior) / len(prior) if prior else 0.0
    ndev = len(set().union(*(history.devs[p] for p in paths))) if paths else 0
    nuc = sum(history.changes[p] for p in paths)
    times = history.author_times[author]
    exp = len(times)
    rexp = sum(1.0 / (1.0 + (when - t) / (365 * DAY)) for t in times)
    sexp = sum(history.author_subsystems[author][s] for s in subs)
    types = [object_type(p) for p in paths]
    head = message.strip().splitlines()[0] if message.strip() else ""
    return {
        "ns": len(subs),
        "nd": len(dirs),
        "nf": len(files),
        "entropy": entropy([f.added + f.deleted for f in files]),
        "la": la,
        "ld": ld,
        "lt": lt,
        "fix": float(fix),
        "ndev": ndev,
        "age": age,
        "nuc": nuc,
        "exp": exp,
        "rexp": rexp,
        "sexp": sexp,
        "prior_fixes": sum(history.fixes[p] for p in paths),
        "new_files": sum(f.is_new for f in files),
        "test_files": sum(".testclasses." in p.lower() for p in paths),
        "clas": types.count("clas"),
        "prog": types.count("prog"),
        "fugr": types.count("fugr"),
        "intf": types.count("intf"),
        "msg_len": len(head),
        "hour": float(int(when // 3600) % 24),
    }


def remember(history: History, author: str, when: float, files: list[FileChange], fix: bool) -> None:
    """Adds a commit to the history, after its features were taken."""
    subs = {subsystem(f.path) for f in files}
    for f in files:
        history.last_touch[f.path] = when
        history.changes[f.path] += 1
        history.devs[f.path].add(author)
        if fix:
            history.fixes[f.path] += 1
    history.author_times[author].append(when)
    for s in subs:
        history.author_subsystems[author][s] += 1
