#!/usr/bin/env python3
"""
Read-only pre-publish audit: the gate a full publish must pass.

Checks the version/changelog agreement, the absence of empty changelog stubs,
the Overview intro and saropa.com link on the cut version, that no link in either
changelog file leaves https://saropa.com/developers, the saropa.com links of
older entries (warning only), i18n key coverage for
both catalogs (manifest %key% and runtime l10n('key')), and the translated
locale files (through the extension's own locale verifier).

Returns a count of BLOCKING failures (0 = clean). Code-quality metrics (file
length, comment coverage, test coverage) live in _quality.py and are gated
separately so this module stays focused on release correctness.

Version:   1.0
Copyright: (c) 2026 Saropa
"""

from __future__ import annotations

import json
import re
import sys

from modules._utils import (
    EXTENSION_DIR,
    PACKAGE_JSON,
    PACKAGE_NLS,
    ROOT_CHANGELOG,
    ROOT_CHANGELOG_HISTORY,
    ROOT_README,
    RUNTIME_LOCALE,
    SRC_DIR,
    detail,
    error,
    header,
    info,
    run,
    success,
    warn,
)

# Informal terms with destructive/malware connotations (BUG-013: the shortcut
# expiry feature was originally called "Time-Bomb") that must never resurface in
# a user-facing surface. Checked only against the surfaces a Marketplace user
# actually sees (manifest strings, the runtime catalog, README, and the
# package.json description) — NOT the changelog, which legitimately documents
# the rename itself ("no longer carries the (Time-Bomb) label") and would
# false-positive on its own fix history.
_BANNED_TERMS = ("time-bomb", "time bomb", "timebomb", "bombed")


def _banned_terms_in_text(label: str, text: str) -> list[str]:
    """Case-insensitive scan of `text` for `_BANNED_TERMS`, tagged with `label`."""
    lowered = text.lower()
    return [f"{label}: \"{term}\"" for term in _BANNED_TERMS if term in lowered]


def _banned_terms_found() -> list[str]:
    """Every banned-term hit across the public-facing string surfaces."""
    hits: list[str] = []
    if PACKAGE_NLS.exists():
        hits += _banned_terms_in_text("package.nls.json", PACKAGE_NLS.read_text(encoding="utf-8"))
    if RUNTIME_LOCALE.exists():
        hits += _banned_terms_in_text("locales/en.json", RUNTIME_LOCALE.read_text(encoding="utf-8"))
    if ROOT_README.exists():
        hits += _banned_terms_in_text("README.md", ROOT_README.read_text(encoding="utf-8"))
    if PACKAGE_JSON.exists():
        description = json.loads(PACKAGE_JSON.read_text(encoding="utf-8")).get("description", "")
        hits += _banned_terms_in_text("package.json description", description)
    return hits
from modules._changelog_links import foreign_link_problems, stale_site_link_problems
from modules._version_changelog import (
    changelog_overview_coverage,
    changelog_overview_problems,
    find_empty_changelog_sections,
    has_unreleased_section,
    read_package_version,
    top_changelog_version,
)

def _used_nls_keys() -> set[str]:
    """All %key% manifest tokens referenced by package.json."""
    if not PACKAGE_JSON.exists():
        return set()
    return set(re.findall(r"%([A-Za-z0-9_.]+)%", PACKAGE_JSON.read_text(encoding="utf-8")))


def _defined_nls_keys() -> set[str]:
    if not PACKAGE_NLS.exists():
        return set()
    return set(json.loads(PACKAGE_NLS.read_text(encoding="utf-8")).keys())


def _used_l10n_keys() -> set[str]:
    """All l10n('key') runtime tokens referenced by production code under src/.

    Test files (src/test/**) are skipped: the l10n unit tests deliberately pass
    bogus keys (e.g. 'this.key.does.not.exist') to exercise the missing-key
    fallback, where l10n returns the key itself. Those fixtures must NOT be
    required to exist in the catalog, or the audit would flag them as missing
    translations when they are intentional negative cases.
    """
    keys: set[str] = set()
    for ts in SRC_DIR.rglob("*.ts"):
        if "test" in ts.relative_to(SRC_DIR).parts:
            continue
        for match in re.finditer(r"""l10n\(\s*['"]([A-Za-z0-9_.]+)['"]""", ts.read_text(encoding="utf-8")):
            keys.add(match.group(1))
    return keys


def _defined_l10n_keys() -> set[str]:
    if not RUNTIME_LOCALE.exists():
        return set()
    return set(json.loads(RUNTIME_LOCALE.read_text(encoding="utf-8")).keys())


# The one definition of what a valid set of locale files is. Run as a child
# process so the publish gate and a hand run of the script cannot disagree.
_VERIFY_LOCALES = EXTENSION_DIR / "scripts" / "i18n" / "verify_locales.py"


def run_translation_check() -> int:
    """Verify the translated locale files. Returns 0 when clean, 1 otherwise.

    Fails closed: a verifier that is missing, crashes or times out exits
    non-zero, which counts as a failed check rather than a skipped one.
    Read-only: the verifier never translates, and writes only with --json.
    """
    # -X utf8 keeps non-ASCII report text intact through a piped Windows stdout.
    result = run(
        [sys.executable, "-X", "utf8", str(_VERIFY_LOCALES)],
        EXTENSION_DIR,
        capture=True,
        check=False,
    )
    if result.returncode == 0:
        success("Translated locale files verified.")
        return 0
    error(f"Locale verification failed (exit {result.returncode}).")
    # Printed even under --quiet: without the report the failure is unfixable.
    for line in f"{result.stdout or ''}\n{result.stderr or ''}".splitlines():
        if line.strip():
            print(f"      {line}")
    return 1


def run_audit(mode: str, *, check_translations: bool = True) -> int:
    """Run read-only pre-publish checks. Returns the number of blocking failures.

    For non-full modes the version/changelog match is informational rather than
    blocking, so verification builds aren't forced to cut a release first.

    *check_translations* is False only for a caller that has already run
    run_translation_check() as its own non-ignorable step.
    """
    header("AUDIT")
    failures = 0
    strict = mode == "full"

    # 1) Version / changelog agreement.
    version = read_package_version()
    top = top_changelog_version(ROOT_CHANGELOG)
    if has_unreleased_section(ROOT_CHANGELOG):
        if strict:
            info("CHANGELOG has [Unreleased]; a full publish will cut it to a version.")
        else:
            info("CHANGELOG has an [Unreleased] section.")
    if top is None:
        msg = "CHANGELOG.md has no '## [x.y.z]' heading."
        (error if strict else info)(msg)
        failures += int(strict)
    elif top != version and not has_unreleased_section(ROOT_CHANGELOG):
        # CHANGELOG is the version source of truth; package.json is reconciled to
        # it. A mismatch is informational, not blocking, even for a full publish:
        # the VERSION step defaults to the CHANGELOG version and prompts the
        # author to confirm or overwrite it, then writes package.json. Blocking
        # here would dead-end exactly the case the version step exists to resolve.
        info(
            f"package.json {version} != CHANGELOG top {top}; the version step will "
            f"set package.json to {top} (confirm or overwrite)."
        )
    else:
        success(f"Version source of truth: CHANGELOG {top or version}")

    # 2) No empty changelog stubs (silent-skip guard).
    empty = find_empty_changelog_sections(ROOT_CHANGELOG)
    if empty:
        error("Empty CHANGELOG section(s): " + ", ".join(f"[{v}]" for v in empty))
        failures += 1
    else:
        success("No empty CHANGELOG sections.")

    # 3) Overview intro and saropa.com link on the cut version (strict only;
    #    until [Unreleased] is cut the release anchor can't be known).
    if strict and top and not has_unreleased_section(ROOT_CHANGELOG):
        problems = changelog_overview_problems(ROOT_CHANGELOG, top)
        if problems:
            for p in problems:
                error(p)
            failures += len(problems)
        else:
            success(f"[{top}] Overview intro and saropa.com link valid.")
        coverage_warning = changelog_overview_coverage(ROOT_CHANGELOG, top)
        if coverage_warning:
            warn(coverage_warning)

    # Links leaving the developers address. Blocking in every mode: unlike the
    # version anchors below, the VERSION step cannot rewrite these.
    foreign = foreign_link_problems(ROOT_CHANGELOG) + foreign_link_problems(ROOT_CHANGELOG_HISTORY)
    if foreign:
        for problem in foreign:
            error(problem)
        failures += len(foreign)
    else:
        success("All changelog links are under saropa.com/developers.")

    # Older entries' saropa.com links (they move when a new major ships). A warning,
    # not a failure: the VERSION step runs after this audit and rewrites them, so
    # blocking here would stop a hand-cut major before it could be fixed.
    if top:
        stale = stale_site_link_problems(ROOT_CHANGELOG, top, skip=top)
        stale += stale_site_link_problems(ROOT_CHANGELOG_HISTORY, top)
        for problem in stale:
            warn(problem)

    # 4) i18n manifest coverage: every %key% has a value in package.nls.json.
    missing_nls = sorted(_used_nls_keys() - _defined_nls_keys())
    if missing_nls:
        error(f"package.json uses {len(missing_nls)} %key% with no value in package.nls.json:")
        for k in missing_nls[:20]:
            detail(f"      %{k}%")
        failures += 1
    else:
        success("All package.json %keys% are defined in package.nls.json.")

    # 5) i18n runtime coverage: every l10n('key') has a value in locales/en.json.
    missing_l10n = sorted(_used_l10n_keys() - _defined_l10n_keys())
    if missing_l10n:
        error(f"Code uses {len(missing_l10n)} l10n key(s) with no value in locales/en.json:")
        for k in missing_l10n[:20]:
            detail(f"      {k}")
        failures += 1
    else:
        success("All l10n('key') calls are defined in locales/en.json.")

    # 6) Banned informal terminology (BUG-013 hardening suggestion): a term with
    # destructive/malware connotations must never resurface in a shipped string
    # after being deliberately renamed away from.
    banned = _banned_terms_found()
    if banned:
        error(f"Banned informal term(s) found in {len(banned)} location(s):")
        for hit in banned:
            detail(f"      {hit}")
        failures += 1
    else:
        success("No banned informal terminology found.")

    # 7) Translated locale files. Counted here so audit-only mode exits non-zero.
    if check_translations:
        failures += run_translation_check()

    print()
    if failures:
        error(f"Audit found {failures} blocking issue(s).")
    else:
        success("Audit clean.")
    return failures
