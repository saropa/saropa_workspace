#!/usr/bin/env python3
"""
The links in the CHANGELOG files, and their upkeep.

The only address a changelog may link under is https://saropa.com/developers.
Each release overview carries one link to that release on the published
changelog pages. It carries the version, and its address also depends on which
major is current, so it goes stale when a heading is renamed or bumped and when
a new major ships. This module computes the expected address, rewrites it, and
reports entries that lack it as well as any link pointing elsewhere. It takes
paths and versions as arguments and reads no global state, so it can run against
temporary files.

Copyright: (c) 2026 Saropa
"""

from __future__ import annotations

import re
from pathlib import Path

from modules._utils import SAROPA_CHANGELOG_URL, SAROPA_DEVELOPERS_URL, VERSION_RE

# Limited to the changelog pages, so another saropa.com link in prose is left alone.
_SITE_LINK_RE = rf"\[saropa\.com\]\({re.escape(SAROPA_CHANGELOG_URL)}[^)]*\)"

# The release link with any "·" before it. Removed before judging the prose, so
# a section that holds only the link is not mistaken for one that has a summary.
OVERVIEW_LINK_RE = rf"\s*·?\s*{_SITE_LINK_RE}"

# Every way a link can be written: inline Markdown, reference definition, HTML
# attribute, and a bare address that renderers turn into a link on their own.
# Relative targets are only visible to the first three, so all are needed.
_LINK_TARGET_RES = (
    re.compile(r"\]\(\s*<?([^)\s>]*)"),
    re.compile(r"^\s{0,3}\[[^\]]+\]:\s*<?([^\s>]+)"),
    re.compile(r"""\b(?:href|src)\s*=\s*["']([^"']*)""", re.IGNORECASE),
    re.compile(r"""((?:\b[a-z][a-z0-9+.-]*://|\bmailto:|\bwww\.)[^\s<>()\[\]"'`]*)""", re.IGNORECASE),
)

# An inline code span renders as literal text, so example syntax quoted in an
# entry (such as a regular expression holding a URL) is not a link.
_CODE_SPAN_RE = re.compile(r"(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)")

# One release section: group 1 is the heading line, 2 its version, 3 the body.
# "[Unreleased]" has no version, so it is never matched.
_SECTION_RE = re.compile(
    rf"^(##[ \t]*\[({VERSION_RE})\][^\n]*\n)(.*?)(?=^##\s|\Z)", re.MULTILINE | re.DOTALL
)


def saropa_release_url(version: str, current_version: str) -> str:
    """Return the saropa.com changelog URL for one release.

    The current major lives on the main changelog page; an older major lives on
    its own "<N>.x/" page. Which file holds the entry makes no difference.
    """
    major = version.split(".", 1)[0]
    folder = "" if major == current_version.split(".", 1)[0] else f"{major}.x/"
    # The page's anchors cannot contain dots: 9.8.3 is published as #v9-8-3.
    return f"{SAROPA_CHANGELOG_URL}{folder}#v{version.replace('.', '-')}"


def _split_overview(body: str) -> tuple[str, str]:
    """Split a section body at its first '###' heading: (overview, the rest)."""
    start = body.find("\n###")
    return (body, "") if start < 0 else (body[:start], body[start:])


def _retarget(overview: str, version: str, current: str) -> str:
    """Return the overview with its release link recomputed for 'version'."""
    site = f"[saropa.com]({saropa_release_url(version, current)})"
    return re.sub(_SITE_LINK_RE, lambda _: site, overview)


def sync_release_links(changelog: Path, current: str) -> bool:
    """Rewrite stale overview links in one changelog file.

    Every entry's saropa.com link is set from its heading and the 'current'
    version. Missing links are not added (the validation reports them). Returns
    True if the file changed.
    """
    if not changelog.exists():
        return False
    # Bytes rather than text mode, so the file keeps its own line endings.
    content = changelog.read_bytes().decode("utf-8")

    def _replace(match: re.Match) -> str:
        heading, version, body = match.groups()
        overview, rest = _split_overview(body)
        return heading + _retarget(overview, version, current) + rest

    updated = _SECTION_RE.sub(_replace, content)
    if updated == content:
        return False
    changelog.write_bytes(updated.encode("utf-8"))
    return True


def _is_allowed_target(target: str) -> bool:
    """True for the developers address itself or anything beneath it.

    A separator must follow the base, so a look-alike such as
    ".../developers-other" is not accepted by a plain prefix match.
    """
    if target == SAROPA_DEVELOPERS_URL:
        return True
    return target.startswith(tuple(SAROPA_DEVELOPERS_URL + sep for sep in "/#?"))


def foreign_link_problems(changelog: Path) -> list[str]:
    """Report every link in the file that is not under the developers address.

    The whole file is checked, including comments and fenced blocks, because
    those still ship in the mirrored copies. Only inline code spans are skipped.
    """
    if not changelog.exists():
        return []
    problems: list[str] = []
    for number, line in enumerate(changelog.read_text(encoding="utf-8").splitlines(), 1):
        visible = _CODE_SPAN_RE.sub("", line)
        found: list[str] = []
        for pattern in _LINK_TARGET_RES:
            # Sentence punctuation after a bare address is not part of it.
            found += [target.rstrip(".,;:!?*_") for target in pattern.findall(visible)]
        # One report per address per line: a Markdown link matches two patterns.
        for target in dict.fromkeys(found):
            if not _is_allowed_target(target):
                problems.append(
                    f"{changelog.name}:{number} links to '{target}'; "
                    f"only links under {SAROPA_DEVELOPERS_URL} are allowed"
                )
    return problems


def stale_site_link_problems(changelog: Path, current: str, skip: str | None = None) -> list[str]:
    """Report every entry whose overview lacks its expected saropa.com link.

    'skip' names a version the caller already validates, to avoid reporting it twice.
    """
    if not changelog.exists():
        return []
    problems: list[str] = []
    for match in _SECTION_RE.finditer(changelog.read_text(encoding="utf-8")):
        _, version, body = match.groups()
        expected = f"[saropa.com]({saropa_release_url(version, current)})"
        if version != skip and expected not in _split_overview(body)[0]:
            problems.append(f"{changelog.name} [{version}] needs the link {expected}")
    return problems
