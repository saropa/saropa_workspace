#!/usr/bin/env python3
"""Organize a folder's loose files into dated ``YYYY.MM/YYYY.MM.DD`` subfolders.

Bundled Saropa Workspace script (self-contained: this entry point plus the
``modules/`` package beside it). Runs against the folder given as the required
first argument — a project's logs/ or reports/ folder, not the project root
itself. There is no default and no "blank means current directory" fallback: a
bare invocation with no target is a hard error, and organizer.unsafe_target_reason
additionally refuses a repository root or this script's own install directory,
so a bad config or a stray manual invocation cannot organize the wrong folder.
``--force`` overrides that refusal for the rare legitimate case, printing a
named WARNING before proceeding rather than silently bypassing it.

Each file is grouped by a date parsed from its name, falling back to the file's
creation time. Empty folders left behind are pruned. Files being actively written,
hidden/dot paths, and already-organized files are left alone.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

# Fail with a clear message on an unsupported interpreter rather than a confusing
# downstream error. The shebang requests python3, but a direct `python <script>`
# launch (or a manifest `command` pointing at an old system python) can bypass it.
# Python 2 cannot parse this file at all — the shebang and the manifest interpreter
# are the mitigation there; this guard covers an old-but-parsing Python 3.
if sys.version_info < (3, 8):
    sys.stderr.write("organize-output requires Python 3.8 or newer.\n")
    raise SystemExit(1)

# Python puts the running file's own directory on sys.path[0], so the bundled
# ``modules`` package imports regardless of the working directory — which is the
# project being organized, not this script's folder.
from modules.organizer import organize_and_prune, unsafe_target_reason  # noqa: E402

# Rating notice from the shared folder beside this script; degrade to a no-op if it is
# absent (the folder ships with the library, so only a copied-out script lacks it).
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "_shared"))
try:
    from saropa_rate_notice import add_no_rate_prompt_argument, print_rate_notice  # noqa: E402
except ImportError:

    def add_no_rate_prompt_argument(parser):
        # Still accept the opt-out without the shared helper, so a saved command line
        # that passes it does not fail argument parsing; hidden from --help because
        # this copy prints no notice to turn off.
        parser.add_argument("--no-rate-prompt", action="store_true", help=argparse.SUPPRESS)

    print_rate_notice = lambda *_args, **_kwargs: None  # noqa: E731


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="organize-output",
        description="Sort a folder's loose files into dated YYYY.MM/YYYY.MM.DD subfolders.",
    )
    parser.add_argument(
        "folder",
        help="Folder to organize — required, e.g. a project's logs/ or reports/ folder.",
    )
    parser.add_argument(
        "--no-prune",
        action="store_true",
        help="Keep empty folders instead of removing them after moving.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Report what would move without changing anything on disk.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help=(
            "Override the safety guard and organize the target anyway, even "
            "if it is this script's own install directory or a repository "
            "root. Use only when you are certain the target is correct."
        ),
    )
    add_no_rate_prompt_argument(parser)
    args = parser.parse_args(argv)

    # No default and no "blank means cwd/project root" fallback: a silent default
    # is exactly what let a bare invocation (no argument, cwd = wherever the
    # terminal happened to be) organize this script's own install folder in
    # practice. Requiring an explicit, non-blank folder makes that a hard error
    # instead of a silent action against the wrong directory.
    folder = args.folder.strip()
    if not folder:
        print("A folder argument is required (blank is not treated as the current directory).")
        return 2
    target = Path(folder).expanduser().resolve()
    if not target.is_dir():
        print(f"Not a folder: {target}")
        return 2

    # Checked here (not only inside organize_and_prune) so --force can print a
    # loud, specific warning naming the exact reason before anything runs —
    # organize_and_prune has no terminal to warn on, only to raise or proceed.
    reason = unsafe_target_reason(target)
    if reason is not None:
        if not args.force:
            print(f"Refusing to organize: {reason}")
            print("Pass --force to override this safety guard.")
            return 2
        print(f"WARNING: --force overriding safety guard — {reason}")

    moved, skipped, removed = organize_and_prune(
        target,
        prune_empty=not args.no_prune,
        dry_run=args.dry_run,
        force=True,
    )

    verb = "Would move" if args.dry_run else "Moved"
    print(
        f"\nDone. {verb} {moved} file(s), skipped {skipped} file(s), "
        f"removed {removed} empty folder(s)."
    )
    # Success point: the folder was organized. A dry run changed nothing, so it is
    # not a success worth a rating notice.
    if not args.dry_run:
        # getattr: the no-op fallback above registers no flag.
        print_rate_notice(no_rate_prompt=getattr(args, "no_rate_prompt", False), argv=argv)
    return 0


if __name__ == "__main__":
    sys.exit(main())
