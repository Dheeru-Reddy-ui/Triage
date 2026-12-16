"""Tests for set R's SZZ labeling and features, on a throwaway git repository with a known history.

Run from apps/ml: python -m unittest discover -s tests -t .
"""

from __future__ import annotations

import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from triage_ml.history.features import entropy, subsystem
from triage_ml.history.pipeline import auc, code_revision, szz, walk
from triage_ml.history.szz import is_cosmetic, is_fix, ranges, useless_line

GIT = ["git", "-c", "user.name=Test Author", "-c", "user.email=test@example.invalid"]

V1 = """CLASS zcl_price DEFINITION PUBLIC.
  PUBLIC SECTION.
    METHODS rate RETURNING VALUE(rv) TYPE p.
ENDCLASS.
CLASS zcl_price IMPLEMENTATION.
  METHOD rate.
    rv = '0.05'.
  ENDMETHOD.
ENDCLASS.
"""


class ClassifierTest(unittest.TestCase):
    def test_fix_messages(self) -> None:
        self.assertTrue(is_fix("Fix dump in ZCL_X when the table is empty"))
        self.assertTrue(is_fix("Closes #123: wrong rounding of discounts"))
        self.assertTrue(is_fix("Fix crash, and a typo in the error message"))
        self.assertFalse(is_fix("fix typo in README"))
        self.assertFalse(is_fix("Fix lint"))
        self.assertFalse(is_fix("Bump version to 1.2.3"))
        self.assertFalse(is_fix("Refactor: rename local variables"))

    def test_cosmetic_messages(self) -> None:
        self.assertTrue(is_cosmetic("Pretty printer run"))
        self.assertTrue(is_cosmetic("refactor: rename variables"))
        self.assertFalse(is_cosmetic("Fix wrong discount"))

    def test_abap_comments_and_blank_lines_are_not_blamed(self) -> None:
        self.assertTrue(useless_line("* a full-line comment"))
        self.assertTrue(useless_line('    " an end-of-line style comment'))
        self.assertTrue(useless_line("   "))
        self.assertFalse(useless_line("    rv = '0.5'."))

    def test_ranges(self) -> None:
        self.assertEqual(ranges([9, 1, 2, 3, 7, 10]), [(1, 3), (7, 7), (9, 10)])


class MetricTest(unittest.TestCase):
    def test_entropy(self) -> None:
        self.assertEqual(entropy([10]), 0.0)
        self.assertAlmostEqual(entropy([5, 5]), 1.0)
        self.assertLess(entropy([9, 1]), 1.0)

    def test_auc(self) -> None:
        self.assertEqual(auc([0, 0, 1, 1], [0.1, 0.2, 0.8, 0.9]), 1.0)
        self.assertEqual(auc([0, 0, 1, 1], [0.9, 0.8, 0.2, 0.1]), 0.0)
        self.assertEqual(auc([0, 1], [0.5, 0.5]), 0.5)

    def test_subsystem(self) -> None:
        self.assertEqual(subsystem("src/objects/zcl_x.clas.abap"), "src/objects")
        self.assertEqual(subsystem("zcl_x.clas.abap"), ".")


class SzzTest(unittest.TestCase):
    """v1, then a bug, then a cosmetic change of the same line, then the fix."""

    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp(prefix="triage-szz-"))
        self.git("init", "-q", "-b", "main")
        self.file = self.dir / "src" / "zcl_price.clas.abap"
        self.file.parent.mkdir(parents=True)
        self.v1 = self.commit(V1, "Add the price class")
        self.bug = self.commit(V1.replace("'0.05'", "'0.50'"), "Raise the campaign rate")
        self.cosmetic = self.commit(V1.replace("rv = '0.05'", "RV = '0.50'"), "Pretty printer run")
        self.fix = self.commit(V1.replace("rv = '0.05'", "RV = '0.05'"), "Fix wrong campaign rate")

    def tearDown(self) -> None:
        shutil.rmtree(self.dir, ignore_errors=True)

    def git(self, *args: str) -> str:
        return subprocess.run(
            [*GIT, "-C", str(self.dir), *args], check=True, capture_output=True, text=True
        ).stdout.strip()

    def commit(self, text: str, message: str) -> str:
        self.file.write_text(text, encoding="utf-8", newline="\n")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def test_blames_the_bug_through_the_cosmetic_commit(self) -> None:
        commits, tasks, _ = walk("test", str(self.dir), self.fix)
        self.assertEqual([t.fix for t in tasks], [self.fix])
        self.assertEqual(tasks[0].lines, [7])
        szz(str(self.dir), commits, tasks)
        self.assertEqual(commits[self.bug].blamed_by, {self.fix})
        self.assertEqual(commits[self.cosmetic].blamed_by, set())
        self.assertEqual(commits[self.v1].blamed_by, set())
        self.assertTrue(commits[self.fix].fix)
        self.assertTrue(commits[self.cosmetic].cosmetic)

    def test_features_use_only_the_history_before_the_commit(self) -> None:
        commits, _, _ = walk("test", str(self.dir), self.fix)
        first, bug = commits[self.v1].features, commits[self.bug].features
        self.assertEqual((first["nuc"], first["exp"], first["new_files"]), (0, 0, 1))
        self.assertEqual((bug["nuc"], bug["exp"], bug["la"], bug["ld"]), (1, 1, 1, 1))
        self.assertEqual(bug["lt"], 9.0)
        self.assertEqual(commits[self.fix].features["prior_fixes"], 0)


class RevisionTest(unittest.TestCase):
    """The summary carries the commit, and whether the tree differed from it."""

    def test_clean_dirty_and_ignored_paths(self) -> None:
        root = Path(tempfile.mkdtemp(prefix="triage-rev-"))
        try:

            def git(*args: str) -> str:
                return subprocess.run(
                    [*GIT, "-C", str(root), *args], check=True, capture_output=True, text=True
                ).stdout.strip()

            git("init", "-q", "-b", "main")
            (root / "apps").mkdir()
            (root / "apps" / "a.py").write_text("a = 1\n", encoding="utf-8")
            git("add", "-A")
            git("commit", "-q", "-m", "init")
            head = git("rev-parse", "--short", "HEAD")
            self.assertEqual(code_revision(root), {"commit": head, "dirty": False})
            (root / "docs").mkdir()
            (root / "docs" / "x.md").write_text("notes\n", encoding="utf-8")
            self.assertFalse(code_revision(root)["dirty"])
            (root / "apps" / "a.py").write_text("a = 2\n", encoding="utf-8")
            self.assertTrue(code_revision(root)["dirty"])
        finally:
            shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
