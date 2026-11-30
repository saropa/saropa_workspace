#!/usr/bin/env python3
"""Detect (and optionally purge) machine translations that are mechanically wrong.

No network, no MT engine, stdlib only. Three entry points share one detector:

  * CLI report   python bad_translations.py            -> per-locale counts + candidates file
  * CLI gate     python bad_translations.py --check    -> exit 1 if any HARD flag ships
  * Auto-prune   prune_bad_cache_entries() is called by generate_locales.py on every
                 generation run, so a flagged cache entry becomes a gap that the normal
                 gap-fill re-translates -- no manual purge step.

HARD flags are unambiguous defects (safe to auto-delete). SOFT flags are heuristics
that need a human glance, so they are reported but never auto-purged.
Measured failure classes this targets (see project_i18n_mt_engine memory): NLLB bare
"ZZ" sentinel leaks, "⁇" for em-dash, hallucinated continuations on short labels,
Qwen word-sense errors on domain terms (via the blocklist). Also: leaked prompt
text, looped words, overlong values, non-Urdu letters in Urdu, lost product names.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # sibling imports work whether run as script or module

from verify_locales import (  # noqa: E402  (path tweak above must run first)
    BACKTICK, CODICON, PH, URL, WORD, discover, flatten, placeholder_problems, suspicious,
)
# The MT shield's own term list and word-boundary patterns, so the output check
# and the shield cannot drift apart. mt_fallback's top level is stdlib only.
from mt_fallback import _BRAND_PATTERNS, _DO_NOT_TRANSLATE  # noqa: E402

EXT = HERE.parent.parent
BLOCKLIST_PATH = HERE / "bad_translations_blocklist.json"

# Leaked shield sentinel (any digit-dropped variant), the "⁇" an engine emits for
# characters it cannot render, the raw shield code points, and LLM chat-template
# tokens. A bare "ZZ" is only a leak when English did not contain it.
#  "_PH0_" / "PH1__" / Cyrillic "ПХ0" are placeholder-shield variants an engine
# echoed back as text (seen in tr/uk/sw/ko output).
_LEAK_RE = re.compile(r"ZZ|q\d+q|⁇|[﷐﷑]|<\||\|>|\[/?INST\]|/no_think|_?PH\d+_*|ПХ\d")

# Characters that prove a locale's output is in its own script. A string that is
# real English prose but has none of these was left untranslated or mangled.
_SCRIPT_RANGES = {
    "ar": "؀-ۿ", "fa": "؀-ۿ", "ur": "؀-ۿ", "he": "֐-׿",
    "hi": "ऀ-ॿ", "bn": "ঀ-৿", "th": "฀-๿",
    "ja": "぀-ヿ一-鿿", "zh": "一-鿿", "ko": "가-힣ᄀ-ᇿ",
    "ru": "Ѐ-ӿ", "uk": "Ѐ-ӿ",
}
_SCRIPT_RE = {loc: re.compile(f"[{rng}]") for loc, rng in _SCRIPT_RANGES.items()}

# Output more than this many times the English length (plus slack) is a model
# running on past the source (hallucinated continuation), not a translation.
_BLOWUP_FACTOR = 4
_BLOWUP_SLACK = 10
# Low floor on purpose: NLLB's measured failure was hallucinated continuations on
# SHORT labels ("Refresh" -> a full invented sentence), so short sources must count.
_MIN_EN_LEN_FOR_BLOWUP = 3


# The engine echoing its numbered "Strict Rules" into a value. UI copy does not
# start a line with "1."; the second branch is the same leak on one line.
_PROMPT_LIST_RE = re.compile(r"(?m)^\s*[1-4]\.\s|\b1\.\s.*\b2\.\s.*\b3\.\s", re.S)

# One to three words repeated 3+ times in a row ("Linea Linea Linea").
_LOOP_RE = re.compile(r"(?<!\w)((?:\w+[\s,]+){0,2}\w+)(?:[\s,]+\1(?!\w)){2,}", re.I)

# CJK loops have no word breaks for _LOOP_RE to see: a 3+ character run twice, a
# 2-character run three times, or one character four times. Thai is left out
# because it legitimately doubles words.
_CJK = "[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]"
_CJK_LOOP_RE = re.compile(rf"({_CJK}{{3,}})\1|({_CJK}{{2}})\2\2|({_CJK})\3\3\3")

# Whole-value length check for long sources. Separate from the prose blowup: a
# leaked prompt keeps code spans and links, so stripping literals can hide it.
_OVERLONG_MIN_EN = 40
_OVERLONG_FACTOR = 2.5

# Sindhi shares the Arabic script with Urdu, so wrong-script passes it. None of
# these code points is in the Urdu alphabet.
_SINDHI_ONLY_RE = re.compile(
    "[\u067a\u067b\u067d\u067f\u0680\u0683\u0684\u0687\u068a\u068b\u068c\u068d\u068f"
    "\u0699\u069a\u06a6\u06aa\u06b1\u06b3\u06bb\u06fd\u06fe]"
)
# Arabic yeh, kaf, teh marbuta and alef maksura: Urdu writes other code points.
_ARABIC_IN_UR_RE = re.compile("[\u064a\u0643\u0629\u0649]")


def _strip_marks(s: str) -> str:
    """Drop combining marks so Devanagari/Bengali words stay whole for matching.

    Regex word characters exclude vowel signs, which split a repeated word into
    fragments and hid the loop. Every copy changes the same way, so a repeat
    stays a repeat.
    """
    return "".join(ch for ch in s if not unicodedata.category(ch).startswith("M"))


def _mt_echo_flags(en: str, loc: str) -> list[tuple[str, str]]:
    """HARD flags for a leaked prompt, a looped word/clause, or an overlong value.

    Prompt and loop are excused when English has the same pattern, so a source
    that really is a numbered list or repeats a word is never purged.
    """
    out: list[tuple[str, str]] = []
    if _PROMPT_LIST_RE.search(loc) and not _PROMPT_LIST_RE.search(en):
        out.append(("hard", "prompt-leak"))
    loop = _LOOP_RE.search(_strip_marks(loc))
    if loop and not _LOOP_RE.search(_strip_marks(en)):
        out.append(("hard", f"loop:{loop.group(1)[:20]}"))
    # A run that English itself contains (a quoted native name) is not a loop.
    cjk = _CJK_LOOP_RE.search(loc)
    if cjk and cjk.group(0) not in en:
        out.append(("hard", f"loop:{cjk.group(0)[:20]}"))
    if len(en) >= _OVERLONG_MIN_EN and len(loc) > _OVERLONG_FACTOR * len(en):
        out.append(("hard", f"overlong:{len(loc)}>{_OVERLONG_FACTOR}x{len(en)}"))
    return out


def _urdu_flags(en: str, loc: str) -> list[tuple[str, str]]:
    """HARD flags for Sindhi or Arabic-only letters in an Urdu value.

    Every match is examined: a letter excused because English carries it must not
    hide a later one that English lacks.
    """
    out: list[tuple[str, str]] = []
    for label, rx in (("sindhi", _SINDHI_ONLY_RE), ("arabic-letter", _ARABIC_IN_UR_RE)):
        ch = next((c for c in rx.findall(loc) if c not in en), None)
        if ch:
            out.append(("hard", f"{label}:U+{ord(ch):04X}"))
    return out


def _product_name_flags(en: str, loc: str) -> list[tuple[str, str]]:
    """HARD flag for each do-not-translate name in *en* that *loc* lost.

    English is matched on word boundaries (what the shield masks); the value by
    substring, because inflecting languages attach suffixes to a kept name.
    """
    return [("hard", f"product-name:{term}") for term in _DO_NOT_TRANSLATE
            if _BRAND_PATTERNS[term].search(en) and term not in loc]


def _strip_literals(s: str) -> str:
    """Remove placeholders, code spans, URLs, icons and brand names; keep prose."""
    s = BACKTICK.sub(" ", s)
    s = URL.sub(" ", s)
    s = PH.sub(" ", s)
    # Icon names are syntax, not words that prove or disprove translation.
    s = CODICON.sub(" ", s)
    for term in _DO_NOT_TRANSLATE:
        s = s.replace(term, " ")
    return s


def load_blocklist(path: Path = BLOCKLIST_PATH) -> list[dict]:
    """Known-wrong renderings: {locale, en_regex, bad_regex}. Missing file = empty."""
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    # The committed empty blocklist is a bare list; calling .get on it crashed
    # every CLI mode and the generator's auto-prune. Both shapes are accepted.
    return data if isinstance(data, list) else data.get("entries", [])


def detect(en: str, loc: str, locale: str, blocklist: list[dict]) -> list[tuple[str, str]]:
    """Return [(severity, reason)] for one translation; severity is 'hard' or 'soft'."""
    out: list[tuple[str, str]] = []
    if not loc.strip():
        # Empty output for a non-empty source is never valid.
        return [("hard", "empty")] if en.strip() else []

    # Leaked sentinels / control tokens. A token is excused only if English itself
    # contains it (e.g. a source that legitimately says "PH2" or "ZZ").
    for m in _LEAK_RE.finditer(loc):
        # Strip the "_" wrapper the regex adds so "PH2" in English excuses "_PH2_".
        if m.group(0).strip("_") in en:
            continue
        out.append(("hard", f"leak:{m.group(0)}"))
        break

    # Placeholder / code span / link drift versus English.
    for msg in placeholder_problems(en, loc):
        out.append(("hard", f"placeholder:{msg}"))

    prose = _strip_literals(en)
    letters = WORD.findall(prose)
    # Wrong script: real English prose in, none of the locale's script out.
    rx = _SCRIPT_RE.get(locale)
    # Require >=2 words (WORD = 3+ letter runs): a lone acronym/token ("URL",
    # "JSON") is legitimately kept in Latin by a correct translation; flagging it
    # made prune delete it on every run so the pending count never settled.
    if rx and loc != en and len(letters) >= 2 and not rx.search(loc):
        out.append(("hard", "wrong-script"))

    # Hallucinated continuation: output vastly longer than the source.
    # Compare PROSE to PROSE: placeholders/brands are stripped from both sides, or a
    # placeholder-heavy source ("{pkg} {to} needs {dep} {range}") looks short in
    # English but long in the locale and false-flags a correct translation.
    n_en = len(prose.strip())
    n_loc = len(_strip_literals(loc).strip())
    if n_en >= _MIN_EN_LEN_FOR_BLOWUP and n_loc > _BLOWUP_FACTOR * n_en + _BLOWUP_SLACK:
        out.append(("hard", f"blowup:{n_loc}>{_BLOWUP_FACTOR}x{n_en}"))

    out.extend(_mt_echo_flags(en, loc))
    # Only Urdu: Arabic and Persian legitimately use some of these letters.
    if locale == "ur":
        out.extend(_urdu_flags(en, loc))
    out.extend(_product_name_flags(en, loc))

    # Known-wrong renderings of domain terms (data-driven; add entries as found).
    for entry in blocklist:
        if entry.get("locale") not in (locale, "*"):
            continue
        if re.search(entry["en_regex"], en, re.I) and re.search(entry["bad_regex"], loc):
            out.append(("hard", f"blocklist:{entry['bad_regex']}"))

    # Short-label heuristics (verify_locales) are noisy -> soft, never auto-purged.
    sus = suspicious(en, loc)
    if sus:
        out.append(("soft", f"label:{sus[1]}"))
    return out


def prune_bad_cache_entries(
    cache: dict[str, str], locale: str, texts: list[str], dict_table: dict[str, str],
) -> int:
    """Auto-prune hook: drop cached translations with a HARD flag so the next
    gap-fill re-translates them. Checks every engine namespace, since the cache
    key depends on the engine that produced the entry. Returns number removed."""
    from mt_fallback import _cache_key, _provenance  # lazy: heavy module
    blocklist = load_blocklist()
    removed = 0
    for text in texts:
        if not text or text in dict_table:
            continue  # curated dictionary entries are never machine output
        for engine in ("qwen", "nllb", "google"):
            key = _cache_key(locale, text, engine)
            val = cache.get(key)
            if val is None:
                continue
            if _provenance.get(key) == "manual":
                continue  # manual overrides are authoritative, never auto-deleted
            if any(sev == "hard" for sev, _ in detect(text, val, locale, blocklist)):
                cache.pop(key, None)
                _provenance.pop(key, None)
                removed += 1
    return removed


def scan_shipped(ext: Path) -> dict[str, list[dict]]:
    """Scan shipped locale files (runtime + manifest) -> {locale: [finding]}."""
    blocklist = load_blocklist()
    fams, locales = discover(ext)
    found: dict[str, list[dict]] = {l: [] for l in locales}
    for fam, (src, pathfn) in fams.items():
        en = flatten(json.loads(src.read_text(encoding="utf-8")))
        for locale in locales:
            p = pathfn(locale)
            if not p.is_file():
                continue
            loc_map = flatten(json.loads(p.read_text(encoding="utf-8")))
            for key, ev in en.items():
                lv = loc_map.get(key)
                if not isinstance(lv, str) or not isinstance(ev, str):
                    continue
                for sev, reason in detect(ev, lv, locale, blocklist):
                    found[locale].append({"family": fam, "key": key, "severity": sev,
                                          "reason": reason, "en": ev, "value": lv})
    return found


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--check", action="store_true", help="exit 1 if any HARD flag ships")
    ap.add_argument("--purge", action="store_true",
                    help="delete HARD-flagged entries from the MT cache (next generate refills)")
    # No literal default path: the old one was a single machine's drive. Unset
    # means a stamped file under <ext>/reports/; an empty string writes nothing.
    ap.add_argument("--out", default=None,
                    help="candidates JSON (default: <ext>/reports/<day>/<stamp>_bad_translations.json)")
    ap.add_argument("--ext", default=str(EXT))
    args = ap.parse_args(argv)

    found = scan_shipped(Path(args.ext))
    hard = Counter()
    soft = Counter()
    for locale, items in found.items():
        for it in items:
            (hard if it["severity"] == "hard" else soft)[locale] += 1
    print(f"{'locale':8}{'hard':>6}{'soft':>6}")
    for locale in sorted(found):
        print(f"{locale:8}{hard[locale]:>6}{soft[locale]:>6}")
    total_hard = sum(hard.values())
    print(f"TOTAL hard={total_hard} soft={sum(soft.values())}")

    if args.out != "" and not args.check:
        if args.out:
            out = Path(args.out)
        else:
            # Lazy: generate_locales imports this module, and the helper is only
            # needed when a candidates file is actually written.
            from generate_locales import timestamped_report_path
            out = timestamped_report_path(Path(args.ext), "bad_translations.json")
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(found, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"candidates -> {out}")

    if args.purge:
        # Purge works on the cache (the generator's source of truth); the shipped
        # files are rewritten from it on the next generate run.
        import shutil
        from mt_fallback import (
            _CACHE_PATH, load_mt_cache, load_provenance, save_mt_cache, save_provenance,
        )
        # Load BEFORE backing up. The backup used to be copied first, so a damaged
        # cache replaced the only good backup and then failed to load. A
        # CacheLoadError from either load now aborts with the backup untouched.
        cache = load_mt_cache()
        load_provenance()
        # Cache is gitignored, so a deletion is otherwise unrecoverable. Keep a
        # timestamp-free single backup beside it; a wrong purge can be undone by
        # copying it back.
        if _CACHE_PATH.is_file():
            backup = _CACHE_PATH.with_suffix(".json.bak")
            shutil.copyfile(_CACHE_PATH, backup)
            print(f"cache backup -> {backup}")
        removed = 0
        for locale, items in found.items():
            # Only English sources that carry a HARD flag are candidates; the prune
            # re-runs the detector on the CACHED value, so a clean cache entry stays.
            texts = sorted({it["en"] for it in items if it["severity"] == "hard"})
            removed += prune_bad_cache_entries(cache, locale, texts, {})
        save_mt_cache(cache)
        save_provenance()
        print(f"purged {removed} cache entr{'y' if removed == 1 else 'ies'}; "
              "run generate_translations.py to refill them")
    if args.check:
        return 1 if total_hard else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
