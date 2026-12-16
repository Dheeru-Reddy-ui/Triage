"""SZZ (Sliwerski, Zimmermann, Zeller 2005) for ABAP, with the usual noise filters.

A bug-fixing commit is found by its message. The lines it deletes or changes in existing ABAP
files are blamed at its parent; the commits that last touched them are bug-introducing candidates.
Following later SZZ work (Kim et al. 2006; da Costa et al. 2017), blame ignores whitespace,
comments and blank lines, and skips cosmetic commits (reformatting, renames, lint runs) so they
aren't blamed for bugs they only moved.
"""

from __future__ import annotations

import re
import subprocess
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

FIX = re.compile(
    r"\b(fix(e[sd]|ing)?|bug(fix)?s?|hotfix|defect|crash(es|ed)?|dump(s)?|short ?dump|"
    r"error(s)?|fault|wrong|incorrect(ly)?|regression|broken|repair(s|ed)?|resolve[sd]? #\d+|closes? #\d+)\b",
    re.IGNORECASE,
)
# Fixes of things that aren't defects in the shipped code.
NOT_A_DEFECT = re.compile(
    r"\b(typos?|spelling|lint(er)?|abaplint|format(ting)?|pretty[ -]?print(er)?|whitespace|indent(ation)?|"
    r"readme|docs?|documentation|changelog|comments?|ci|build|pipeline|workflow|unit ?tests?|test(s)? only|"
    r"version bump|bump version|merge)\b",
    re.IGNORECASE,
)
COSMETIC = re.compile(
    r"\b(pretty[ -]?print(er)?|reformat(ted|ting)?|format(ting)?|whitespace|indent(ation)?|keyword case|"
    r"rename[sd]?|refactor(ing|ed)?|clean ?up|cleanup|abaplint|lint(er)? fix(es)?|downport|line length)\b",
    re.IGNORECASE,
)
BOTS = re.compile(r"(dependabot|renovate|github-actions|\[bot\])", re.IGNORECASE)


def is_fix(message: str) -> bool:
    """A commit that fixes a defect, judged by its first line and body (the usual SZZ heuristic)."""
    head = message.strip().splitlines()[0] if message.strip() else ""
    if not FIX.search(message):
        return False
    # "Fix typo", "fix lint" and the like: a defect word, but only about non-code.
    return not (NOT_A_DEFECT.search(head) and not re.search(r"\b(bug|crash|dump|regression)\b", head, re.I))


def is_cosmetic(message: str) -> bool:
    head = message.strip().splitlines()[0] if message.strip() else ""
    return bool(COSMETIC.search(head))


def is_bot(author: str) -> bool:
    return bool(BOTS.search(author))


def useless_line(line: str) -> bool:
    """Blank lines and ABAP comments: a `*` in the first column or a line that starts with `"`."""
    stripped = line.strip()
    return not stripped or line.startswith("*") or stripped.startswith('"')


def ranges(lines: Iterable[int]) -> list[tuple[int, int]]:
    """Consecutive line numbers folded into inclusive ranges, for `git blame -L`."""
    out: list[tuple[int, int]] = []
    for n in sorted(set(lines)):
        if out and n == out[-1][1] + 1:
            out[-1] = (out[-1][0], n)
        else:
            out.append((n, n))
    return out


@dataclass
class BlameResult:
    """Commits that last touched the blamed lines, and how many lines each one owns."""

    lines_by_commit: dict[str, int] = field(default_factory=dict)
    unblamable: int = 0


def blame(
    repo: str,
    parent: str,
    path: str,
    lines: Sequence[int],
    ignore_revs_file: str | None = None,
) -> BlameResult:
    """`git blame -w` of the given lines of `path` at `parent`, in porcelain form."""
    result = BlameResult()
    spans = ranges(lines)
    if not spans:
        return result
    cmd = ["git", "-C", repo, "blame", "-w", "--porcelain"]
    if ignore_revs_file:
        cmd += ["--ignore-revs-file", ignore_revs_file]
    for a, b in spans:
        cmd += ["-L", f"{a},{b}"]
    cmd += [parent, "--", path]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        result.unblamable += len(lines)
        return result
    # Porcelain: each blamed line starts with "<sha> <orig> <final> [<count>]" and ends with a
    # tab-prefixed content line.
    for row in proc.stdout.splitlines():
        m = re.match(r"^([0-9a-f]{40}) \d+ \d+", row)
        if not m:
            continue
        sha = m.group(1)
        if sha.startswith("0000000"):
            result.unblamable += 1
            continue
        result.lines_by_commit[sha] = result.lines_by_commit.get(sha, 0) + 1
    return result
