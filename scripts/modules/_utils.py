#!/usr/bin/env python3
"""
Shared primitives for the Saropa Workspace release toolchain.

Holds the things every other module needs: the repository layout (resolved from
this file so the tools work regardless of the caller's cwd), shared regexes and
identity constants, colored terminal output that degrades gracefully on Windows,
and the command runner. Kept dependency-free (stdlib only) so the toolchain runs
on a clean Python with no virtualenv.

Version:   1.0
Copyright: (c) 2026 Saropa
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import time
from enum import Enum
from pathlib import Path

# --------------------------------------------------------------------------- #
# Repository layout. This file lives at <repo>/scripts/modules/_utils.py, so the
# repo root is three parents up. Every path below is derived from it so the
# toolchain resolves the same files no matter where it is invoked from.
# --------------------------------------------------------------------------- #
REPO_ROOT = Path(__file__).resolve().parent.parent.parent
EXTENSION_DIR = REPO_ROOT / "extension"
PACKAGE_JSON = EXTENSION_DIR / "package.json"
PACKAGE_NLS = EXTENSION_DIR / "package.nls.json"
RUNTIME_LOCALE = EXTENSION_DIR / "src" / "i18n" / "locales" / "en.json"
SRC_DIR = EXTENSION_DIR / "src"
ROOT_README = REPO_ROOT / "README.md"
EXTENSION_README = EXTENSION_DIR / "README.md"
ROOT_CHANGELOG = REPO_ROOT / "CHANGELOG.md"
EXTENSION_CHANGELOG = EXTENSION_DIR / "CHANGELOG.md"
# Older releases moved out of the root changelog; not shipped in the extension.
ROOT_CHANGELOG_HISTORY = REPO_ROOT / "CHANGELOG_HISTORY.md"

# The extension's README and CHANGELOG are generated copies of the repo-root
# files, not authored separately. The root pair is the single source of truth;
# _build.sync_extension_docs() regenerates these before every package so the
# published .vsix can never drift from the root docs. They are git-ignored and a
# write hook blocks hand-edits (scripts/hooks/generated_docs_guard.py).
GENERATED_DOC_PAIRS = ((ROOT_README, EXTENSION_README), (ROOT_CHANGELOG, EXTENSION_CHANGELOG))

# Marketplace / GitHub identity. publisher + name from package.json form the
# extension id used in store URLs and the propagation queries.
GITHUB_REPO = "saropa/saropa_workspace"
MARKETPLACE_MANAGE_URL = "https://marketplace.visualstudio.com/manage/publishers/saropa"
# The only address a changelog may link under: every mirrored copy sends its
# readers to the original site, never to a repository or a third party.
SAROPA_DEVELOPERS_URL = "https://saropa.com/developers"
# The original of the changelog, which the mirrored copies (GitHub, Marketplace)
# link back to. Older majors live under "<N>.x/" beneath this address.
SAROPA_CHANGELOG_URL = f"{SAROPA_DEVELOPERS_URL}/saropa-workspace/changelog/"

# Semantic version with optional pre-release suffix (1.0.1, 1.0.1-beta.2).
VERSION_RE = r"\d+\.\d+\.\d+(?:-[\w]+(?:\.[\w]+)*)?"


# --------------------------------------------------------------------------- #
# Colored output. ANSI codes degrade to plain text where the terminal can't
# render them; enable_ansi_support() turns on virtual-terminal processing on
# Windows so the same codes work in CMD and PowerShell.
# --------------------------------------------------------------------------- #


class Color(Enum):
    GREEN = "\033[92m"
    YELLOW = "\033[93m"
    RED = "\033[91m"
    CYAN = "\033[96m"
    WHITE = "\033[97m"
    DIM = "\033[2m"
    BOLD = "\033[1m"
    RESET = "\033[0m"


# When True (set by --quiet), only warnings and errors print. Info/success/
# headers are suppressed so a CI log stays terse. Module-level so the output
# helpers below read it directly; set_quiet()/is_quiet() are the public surface.
_QUIET = False

# When True (set by --headless), all interactive prompts are bypassed: version
# defaults to the auto-computed value, PAT prompts are skipped (env vars must be
# pre-set), local install is skipped, and step failures use the _ON_FAILURE
# policy instead of prompting. This lets an agent or CI pipeline drive the full
# publish without stdin.
#
# CONTRACT: every input() call in the publish pipeline MUST be guarded by
# `if is_headless(): <return a sensible default>`. Adding a new prompt without
# this guard will hang unattended runs. Grep for `input(` across scripts/ to
# audit compliance.
_HEADLESS = False

# The failure policy in headless mode: "abort" (default — stop on first failure),
# "ignore" (continue as though the step passed), or "retry" (re-run the step
# once then abort — capped to prevent infinite loops without a human operator).
_ON_FAILURE = "abort"

# Tracks whether the headless retry has already been used for the current step.
# Reset by prompt_on_failure each time it returns "retry"; on the second
# consecutive failure it escalates to "abort" so no step can loop forever.
_HEADLESS_RETRIED = False

# When True (set by --json), the run emits a single JSON object to stdout at
# exit containing mode, version, exit code, step timing, and store URLs.
# Intended for programmatic consumers (agents, CI dashboards). The colored
# terminal output is suppressed (implies --quiet).
_JSON_OUTPUT = False


def set_quiet(value: bool) -> None:
    global _QUIET
    _QUIET = value


def is_quiet() -> bool:
    return _QUIET


def set_headless(value: bool) -> None:
    global _HEADLESS
    _HEADLESS = value


def is_headless() -> bool:
    return _HEADLESS


def set_on_failure(policy: str) -> None:
    """Set the headless failure policy: 'abort', 'ignore', or 'retry'."""
    global _ON_FAILURE
    if policy not in ("abort", "ignore", "retry"):
        raise ValueError(f"Invalid --on-failure policy: {policy!r}")
    _ON_FAILURE = policy


def set_json_output(value: bool) -> None:
    global _JSON_OUTPUT
    _JSON_OUTPUT = value


def is_json_output() -> bool:
    return _JSON_OUTPUT


def reset_headless_retry() -> None:
    """Clear the headless retry-used flag; call once before each new step.

    _HEADLESS_RETRIED is only ever cleared inside prompt_on_failure() when a
    non-retry policy is chosen — a step that fails once, retries, then
    succeeds never calls prompt_on_failure() again, so the flag stays True.
    Without this reset, the *next* step's first failure reads that stale True
    and escalates straight to abort instead of getting its own single retry.
    """
    global _HEADLESS_RETRIED
    _HEADLESS_RETRIED = False




def enable_ansi_support() -> None:
    """Enable ANSI escape sequences on Windows and force UTF-8 stdout.

    No-op for ANSI on macOS/Linux (native). On Windows the default cp1252 stdout
    cannot print the check/cross glyphs and bar characters, so reconfigure to
    UTF-8 too.
    """
    if sys.platform == "win32":
        try:
            import ctypes
            from ctypes import wintypes

            kernel32 = ctypes.windll.kernel32
            handle = kernel32.GetStdHandle(-11)  # STD_OUTPUT_HANDLE
            mode = wintypes.DWORD()
            kernel32.GetConsoleMode(handle, ctypes.byref(mode))
            # 0x0004 = ENABLE_VIRTUAL_TERMINAL_PROCESSING
            kernel32.SetConsoleMode(handle, mode.value | 0x0004)
        except Exception:
            # A locked-down console may refuse; colored output just degrades.
            pass
        if "TERM" not in os.environ:
            os.environ["TERM"] = "xterm-256color"
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        pass


def _c(msg: str, color: Color) -> str:
    return f"{color.value}{msg}{Color.RESET.value}"


def header(title: str) -> None:
    if _QUIET:
        return
    print()
    print(_c("=" * 64, Color.CYAN))
    print(_c(f"  {title}", Color.CYAN))
    print(_c("=" * 64, Color.CYAN))


def info(msg: str) -> None:
    if not _QUIET:
        print(_c(f"  i {msg}", Color.CYAN))


def detail(msg: str) -> None:
    if not _QUIET:
        print(f"  {msg}")


def success(msg: str) -> None:
    if not _QUIET:
        print(_c(f"  + {msg}", Color.GREEN))


def warn(msg: str) -> None:
    print(_c(f"  ! {msg}", Color.YELLOW))


def error(msg: str) -> None:
    print(_c(f"  x {msg}", Color.RED))


def fail(msg: str, code: int) -> int:
    print()
    error(msg)
    return code


def prompt_on_failure(label: str) -> str:
    """Ask how to handle a failed step: 'ignore', 'retry' (default), or 'abort'.

    Retry is the default because most publish failures are transient — a flaky
    npm registry, a tag that has not propagated yet, a PAT just refreshed — so
    re-running the single failed step is cheaper than restarting the pipeline.
    Ignore continues as though the step passed (only safe when the failure is
    known-benign); abort stops the run.

    In headless mode the --on-failure policy is applied without prompting. A
    non-interactive stdin (CI, piped input) falls back to abort so an unattended
    run never hangs or silently swallows a real failure.
    """
    # Headless mode: apply the configured policy without prompting. The retry
    # policy is capped at one attempt per step — a second consecutive failure
    # escalates to abort so no step can loop forever without a human operator.
    if _HEADLESS:
        global _HEADLESS_RETRIED
        policy = _ON_FAILURE
        if policy == "retry" and _HEADLESS_RETRIED:
            policy = "abort"
            warn(f"{label} failed again after retry; escalating to abort.")
        else:
            info(f"{label} failed; headless policy is '{policy}'.")
        if policy == "retry":
            _HEADLESS_RETRIED = True
        else:
            _HEADLESS_RETRIED = False
        return policy
    if not sys.stdin or not sys.stdin.isatty():
        error(f"{label} failed; non-interactive session, aborting.")
        return "abort"
    while True:
        try:
            choice = input(f"  {label} failed. [i]gnore / [r]etry / [a]bort (default retry): ").strip().lower()
        except (EOFError, KeyboardInterrupt):
            print()
            return "abort"
        if choice in ("", "r", "retry"):
            return "retry"
        if choice in ("i", "ignore"):
            return "ignore"
        if choice in ("a", "abort"):
            return "abort"
        warn("Enter i, r, or a.")


# cspell:disable
def show_logo() -> None:
    """Print the Saropa 'S' logo. Pure branding; never references any tooling.

    Suppressed in quiet mode so --json output stays machine-parseable.
    """
    if _QUIET:
        return
    logo = """
\033[38;5;208m                               ....\033[0m
\033[38;5;208m                       `-+shdmNMMMMNmdhs+-\033[0m
\033[38;5;209m                    -odMMMNyo/-..````.++:+o+/-\033[0m
\033[38;5;215m                 `/dMMMMMM/`          ``````````\033[0m
\033[38;5;220m                `dMMMMMMMMNdhhhdddmmmNmmddhs+-\033[0m
\033[38;5;226m                /MMMMMMMMMMMMMMMMMMMMMMMMMMMMMNh\\\033[0m
\033[38;5;190m              . :sdmNNNNMMMMMNNNMMMMMMMMMMMMMMMMm+\033[0m
\033[38;5;154m              o     `..~~~::~+==+~:/+sdNMMMMMMMMMMMo\033[0m
\033[38;5;118m              m                        .+NMMMMMMMMMN\033[0m
\033[38;5;123m              m+                         :MMMMMMMMMm\033[0m
\033[38;5;87m              /N:                        :MMMMMMMMM/\033[0m
\033[38;5;51m               oNs.                    `+NMMMMMMMMo\033[0m
\033[38;5;45m                :dNy/.              ./smMMMMMMMMm:\033[0m
\033[38;5;39m                 `/dMNmhyso+++oosydNNMMMMMMMMMd/\033[0m
\033[38;5;33m                    .odMMMMMMMMMMMMMMMMMMMMdo-\033[0m
\033[38;5;57m                       `-+shdNNMMMMNNdhs+-\033[0m
\033[38;5;57m                               ````\033[0m
"""
    print(logo)
    print(_c("  Saropa Workspace publisher", Color.WHITE))
    print(_c("  (c) 2026 Saropa  -  https://saropa.com", Color.DIM))
# cspell:enable


# --------------------------------------------------------------------------- #
# Command execution.
# --------------------------------------------------------------------------- #


# Seconds before any child process is killed unless the caller passes its own.
DEFAULT_TIMEOUT = 900

# Tell every child tool never to wait on a human: git never asks for credentials
# or opens an editor, gh never prompts. Combined with stdin=DEVNULL, a tool that
# wants input fails with an error instead of hanging.
_NON_INTERACTIVE_ENV = {
    "GIT_TERMINAL_PROMPT": "0",
    "GIT_EDITOR": "true",
    "GH_PROMPT_DISABLED": "1",
}


def run(
    args: list[str],
    cwd: Path,
    *,
    check: bool = True,
    capture: bool = False,
    timeout: float | None = DEFAULT_TIMEOUT,
    label: str | None = None,
) -> subprocess.CompletedProcess:
    """Run a command and return the completed process.

    When --json output is active, subprocess stdout/stderr is captured even if
    the caller did not ask for it, so the JSON line is the only stdout output.

    Commands are not echoed to the log: the step headers and result lines already
    say what is happening, and printing the raw argv adds noise (and would surface
    internal tooling invocations the operator does not need to read).

    shell=False (args list) to avoid quoting pitfalls with paths that contain
    spaces. On Windows, npm/vsce/ovsx/gh are .cmd shims, so resolve them via
    shutil.which to get an executable path subprocess can launch directly.
    Output is forced to UTF-8 with replacement so a stray byte never crashes the
    run on a Windows cp1252 console.

    stdin is closed (DEVNULL) so a tool that wants to ask a question (for example
    npx's "Ok to proceed?" install prompt) gets EOF and fails fast instead of
    waiting forever on input the operator cannot see. *timeout* (seconds) kills a
    command that hangs; the result then has returncode 124. When *label* is set
    and the terminal is interactive, a live elapsed-time line is shown while a
    captured command runs.
    """
    # --json mode captures all subprocess output so only the JSON line hits stdout.
    effective_capture = capture or _JSON_OUTPUT
    exe = shutil.which(args[0]) or args[0]
    cmd = [exe, *args[1:]]
    kwargs = dict(
        cwd=str(cwd),
        text=True,
        encoding="utf-8",
        errors="replace",
        stdin=subprocess.DEVNULL,
        env={**os.environ, **_NON_INTERACTIVE_ENV},
    )
    if effective_capture:
        kwargs["stdout"] = subprocess.PIPE
        kwargs["stderr"] = subprocess.PIPE
    show_progress = bool(label) and effective_capture and not _QUIET and sys.stdout.isatty()
    proc = subprocess.Popen(cmd, **kwargs)
    start = time.monotonic()
    out = err = ""
    timed_out = False
    # communicate() in short slices so the elapsed ticker can refresh and the
    # timeout is enforced without a second thread.
    while True:
        try:
            out, err = proc.communicate(timeout=1.0)
            break
        except subprocess.TimeoutExpired:
            elapsed = time.monotonic() - start
            if timeout is not None and elapsed >= timeout:
                proc.kill()
                out, err = proc.communicate()
                timed_out = True
                break
            if show_progress:
                sys.stdout.write(f"\r  ... {label} ({int(elapsed)}s)")
                sys.stdout.flush()
    if show_progress:
        sys.stdout.write("\r" + " " * (len(label or "") + 20) + "\r")
        sys.stdout.flush()
    returncode = 124 if timed_out else proc.returncode
    if timed_out:
        err = (err or "") + f"\nTimed out after {int(timeout or 0)}s."
    result = subprocess.CompletedProcess(cmd, returncode, out, err)
    if check and returncode != 0:
        raise subprocess.CalledProcessError(returncode, cmd, out, err)
    return result


# Lines that mark a real failure in test-runner output. "fail 0" in a summary must NOT match, so the
# count pattern requires a non-zero digit.
_FAILURE_LINE = re.compile(r"✖|\bnot ok\b|\bfail [1-9]|Could not launch|\bError\b")


def print_failure_tail(result: subprocess.CompletedProcess, *, limit: int = 12) -> None:
    """Print the failing lines of a captured failed command, then its last few lines for triage.

    The raw tail alone misleads when a runner executes in batches: the last batch can pass
    while an earlier one failed, so the tail shows a green summary for a red run. Failure
    lines are surfaced first (capped) so the real cause is never scrolled out of view."""
    combined = ((result.stdout or "") + (result.stderr or "")).strip()
    if not combined:
        return
    lines = combined.splitlines()
    failures = [ln for ln in lines if _FAILURE_LINE.search(ln)]
    if failures:
        warn(f"Failure lines ({len(failures)}, first {min(len(failures), 40)} shown):")
        for line in failures[:40]:
            print(f"      {line.strip()}")
    tail = lines[-limit:]
    if len(lines) > limit:
        warn(f"... ({len(lines) - limit} earlier line(s) omitted)")
    for line in tail:
        print(f"      {line}")
