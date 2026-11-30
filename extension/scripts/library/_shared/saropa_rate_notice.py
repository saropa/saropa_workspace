#!/usr/bin/env python3
"""Rating notice the bundled Saropa Workspace library scripts print after success.

Each script calls ``print_rate_notice`` explicitly at its own success point (never
from ``atexit`` or an exit-code wrapper: several scripts exit 0 after an aborted
confirmation, a dry run or a caught failure, and none of those is a success).

The notice goes to STDERR only, so STDOUT stays byte-identical for anything that
reads it. It is suppressed by:

- ``--no-rate-prompt`` on the command line (every script accepts it);
- ``"rate_prompt": false`` at the top level of the project's
  ``.saropa/saropa-workspace.json`` (or the legacy ``.vscode/`` location);
- ``-h`` / ``--help`` and ``--dry-run`` on the command line, so a help or
  preview run never asks for a rating.

A missing, unreadable or non-object project file never fails the script: the
notice simply prints.

Copyright: (c) 2026 Saropa
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import List, Optional, Sequence

# Set by the extension for a library run (exec/scriptRunner.ts, PROJECT_FILE_ENV):
# the open project's config file. A script cannot read the configDir setting, and
# its working directory is not trusted to be the project.
PROJECT_FILE_ENV = "SAROPA_WORKSPACE_PROJECT_FILE"

# The command-line opt-out, accepted by every bundled script.
NO_RATE_PROMPT_FLAG = "--no-rate-prompt"

# Arguments that mean "not a real run": no notice after them.
_NON_RUN_FLAGS = ("-h", "--help", "--dry-run")

# Config folders searched, in order, when a script is launched by hand (no env var).
_CONFIG_DIRS = (".saropa", ".vscode")
_CONFIG_FILENAME = "saropa-workspace.json"

# Larger project files are not read for the opt-out (the notice then prints). Real
# project files are a few kilobytes; this only bounds a wrong path.
_MAX_PROJECT_FILE_BYTES = 5 * 1024 * 1024

_STORE_URL = "https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace"
_MARKETPLACE_REVIEW_URL = f"{_STORE_URL}&ssr=false#review-details"
_OPEN_VSX_REVIEW_URL = "https://open-vsx.org/extension/saropa/saropa-workspace/reviews"
_ISSUES_URL = "https://github.com/saropa/saropa_workspace/issues"

# At most four lines, by design: short enough not to bury the script's own output.
NOTICE_LINES = (
    "Finding Saropa Workspace helpful? A quick rating or review helps other developers "
    f"find it, and it really motivates the people building it. Every one counts! {_STORE_URL}",
    f"Review: {_MARKETPLACE_REVIEW_URL} or {_OPEN_VSX_REVIEW_URL}",
    f"If it could be more helpful, please raise an issue report: {_ISSUES_URL}",
    f'Turn off: {NO_RATE_PROMPT_FLAG}, or "rate_prompt": false in .saropa/saropa-workspace.json',
)


def add_no_rate_prompt_argument(parser: argparse.ArgumentParser) -> None:
    """Adds the opt-out flag to an argparse parser, so the flag never fails parsing."""
    parser.add_argument(
        NO_RATE_PROMPT_FLAG,
        action="store_true",
        help="do not print the rating notice after a successful run",
    )


def strip_no_rate_prompt_flag(args: Sequence[str]) -> List[str]:
    """The arguments without the opt-out flag, for a script that forwards its arguments."""
    return [arg for arg in args if arg != NO_RATE_PROMPT_FLAG]


def resolve_project_file(launch_dir: Optional[str] = None) -> Optional[Path]:
    """The project config file to read the opt-out from, or None when there is none.

    Call it before the script changes directory: the hand-launched fallback looks
    under the launch directory. The extension's environment variable wins, because
    a library run's working directory is not always the project.
    """
    from_env = os.environ.get(PROJECT_FILE_ENV, "").strip()
    if from_env:
        return Path(from_env)
    base = Path(launch_dir) if launch_dir else Path.cwd()
    for folder in _CONFIG_DIRS:
        candidate = base / folder / _CONFIG_FILENAME
        if candidate.is_file():
            return candidate
    return None


def _project_opted_out(project_file: Optional[Path]) -> bool:
    """True only for a readable JSON object whose top-level rate_prompt is false."""
    if project_file is None:
        return False
    try:
        # Only a regular file of a sane size is read: the path can come from an
        # environment variable, and a FIFO or device there would block the script at
        # its success point, or a huge file would stall it, all for one boolean.
        if not project_file.is_file() or project_file.stat().st_size > _MAX_PROJECT_FILE_BYTES:
            return False
        data = json.loads(project_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        # Missing, unreadable or invalid file: print the notice, never fail the run.
        return False
    return isinstance(data, dict) and data.get("rate_prompt") is False


def _non_run_requested(argv: Sequence[str]) -> bool:
    """True when the command line asked for help or a dry run, or for no notice."""
    return any(arg == NO_RATE_PROMPT_FLAG or arg in _NON_RUN_FLAGS for arg in argv)


def print_rate_notice(
    no_rate_prompt: bool = False,
    project_file: Optional[Path] = None,
    argv: Optional[Sequence[str]] = None,
) -> None:
    """Prints the notice on STDERR unless suppressed. Never raises.

    ``no_rate_prompt`` is the parsed flag for argparse scripts; ``argv`` defaults to
    ``sys.argv[1:]`` and is checked for the flag too, so scripts that read no
    arguments get the same opt-out. ``project_file`` is the path resolved before any
    directory change; when omitted it is resolved now.
    """
    try:
        if no_rate_prompt or _non_run_requested(sys.argv[1:] if argv is None else argv):
            return
        if project_file is None:
            project_file = resolve_project_file()
        if _project_opted_out(project_file):
            return
        # Flush STDOUT first so the notice appears after the script's own output in
        # a shared terminal; STDOUT's bytes are unchanged.
        sys.stdout.flush()
        sys.stderr.write("\n".join(NOTICE_LINES) + "\n")
        sys.stderr.flush()
    except Exception:  # noqa: BLE001 - the notice must never fail the script
        return
