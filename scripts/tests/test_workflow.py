#!/usr/bin/env python3
"""
Regression tests for _attempt()'s headless failure-policy handling in modules/_workflow.py.

Covers two bugs found by review of the --headless mode: (1) the retry-used flag
was module-global and only ever cleared inside prompt_on_failure() on a
non-retry outcome, so a step that failed once, retried, and then succeeded left
the flag set — the *next* step's first failure then read that stale True and
escalated straight to abort instead of getting its own single retry; and (2) a
critical step (Git sync, Git + release) reused the generic ignore path, so
--on-failure=ignore could skip past a failed rebase/stash-pop and let the
pipeline build on top of an unresolved conflict.

These tests exercise _attempt() directly against modules._utils's headless
globals rather than a real git repository, resetting the module state around
each test since it is process-global.

Run:  python scripts/tests/test_workflow.py
"""

from __future__ import annotations

import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

_SCRIPTS_DIR = str(Path(__file__).resolve().parent.parent)
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

from modules import _utils  # noqa: E402
from modules._audit import run_audit, run_translation_check  # noqa: E402
from modules._workflow import _attempt, run_mode  # noqa: E402


class HeadlessRetryTest(unittest.TestCase):
    def setUp(self) -> None:
        _utils.set_headless(True)
        _utils.set_on_failure("retry")
        self.addCleanup(_utils.set_headless, False)
        self.addCleanup(_utils.set_on_failure, "abort")

    def test_retry_cap_does_not_leak_into_the_next_step(self) -> None:
        # Step A: fails once, then succeeds on its single headless retry.
        calls_a = {"n": 0}

        def step_a() -> int:
            calls_a["n"] += 1
            return 0 if calls_a["n"] >= 2 else 1

        code_a, aborted_a = _attempt("Step A", step_a)
        self.assertEqual((code_a, aborted_a), (0, False))
        self.assertEqual(calls_a["n"], 2)

        # Step B: fails once. Without the reset, the leftover retry-used flag
        # from Step A makes this look like a second consecutive failure and
        # escalates straight to abort — it must instead get its own retry.
        calls_b = {"n": 0}

        def step_b() -> int:
            calls_b["n"] += 1
            return 0 if calls_b["n"] >= 2 else 1

        code_b, aborted_b = _attempt("Step B", step_b)
        self.assertEqual((code_b, aborted_b), (0, False))
        self.assertEqual(calls_b["n"], 2, "Step B did not get its own retry")

    def test_retry_still_escalates_to_abort_on_repeated_failure(self) -> None:
        # A step that keeps failing must still abort after its one retry —
        # the per-step reset must not turn "retry" into unlimited retries.
        calls = {"n": 0}

        def always_fails() -> int:
            calls["n"] += 1
            return 1

        code, aborted = _attempt("Always fails", always_fails)
        self.assertTrue(aborted)
        self.assertEqual(code, 1)
        self.assertEqual(calls["n"], 2, "expected exactly one retry before abort")


class AllowIgnoreTest(unittest.TestCase):
    def setUp(self) -> None:
        _utils.set_headless(True)
        _utils.set_on_failure("ignore")
        self.addCleanup(_utils.set_headless, False)
        self.addCleanup(_utils.set_on_failure, "abort")

    def test_ignore_policy_is_honored_by_default(self) -> None:
        code, aborted = _attempt("Non-critical", lambda: 1)
        self.assertEqual((code, aborted), (0, False))

    def test_allow_ignore_false_forces_abort_even_under_ignore_policy(self) -> None:
        # A failed Git sync can leave the repo mid-rebase or mid-conflict;
        # --on-failure=ignore must not be able to wave that through.
        code, aborted = _attempt("Git sync", lambda: 7, allow_ignore=False)
        self.assertTrue(aborted)
        self.assertEqual(code, 7)


class TranslationCheckTest(unittest.TestCase):
    """The verifier's exit code decides the check; the child is always stubbed."""

    def _check(self, returncode: int) -> int:
        done = subprocess.CompletedProcess([], returncode, "report line", "")
        with patch("modules._audit.run", return_value=done) as mock_run, patch("builtins.print"):
            code = run_translation_check()
        self.assertTrue(mock_run.call_args.args[0][-1].endswith("verify_locales.py"))
        return code

    def test_clean_verifier_passes(self) -> None:
        self.assertEqual(self._check(0), 0)

    def test_any_nonzero_exit_fails(self) -> None:
        # Covers both found problems (1) and a verifier that could not run (2).
        self.assertEqual(self._check(1), 1)
        self.assertEqual(self._check(2), 1)

    def test_audit_counts_a_translation_failure(self) -> None:
        # Compared against a passing run so unrelated audit findings cancel out.
        with patch("builtins.print"):
            with patch("modules._audit.run_translation_check", return_value=0):
                baseline = run_audit("audit")
            with patch("modules._audit.run_translation_check", return_value=1):
                self.assertEqual(run_audit("audit"), baseline + 1)


class FullPublishTranslationGateTest(unittest.TestCase):
    """A full publish stops at a failed translation check, whatever the policy."""

    def setUp(self) -> None:
        _utils.set_headless(True)
        _utils.set_on_failure("ignore")
        self.addCleanup(_utils.set_headless, False)
        self.addCleanup(_utils.set_on_failure, "abort")

    # sync_with_remote is stubbed so no git command can run from this test.
    @patch("builtins.print")
    @patch("modules._workflow.publish_marketplaces")
    @patch("modules._workflow.run_audit")
    @patch("modules._workflow.run_translation_check", return_value=1)
    @patch("modules._workflow.sync_with_remote", return_value=0)
    def test_failure_cannot_be_ignored(self, _sync, _check, mock_audit, mock_publish, _print) -> None:
        self.assertEqual(run_mode("full"), 3)
        mock_audit.assert_not_called()
        mock_publish.assert_not_called()


if __name__ == "__main__":
    unittest.main()
