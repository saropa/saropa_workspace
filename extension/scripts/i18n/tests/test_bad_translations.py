"""Tests for bad_translations.detect(): every defect class fires, clean text does not."""

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import bad_translations as bt  # noqa: E402

BLOCK = [{"locale": "de", "en_regex": "file watching", "bad_regex": "Dateibewertung"}]


def hard(en: str, loc: str, locale: str = "de") -> list[str]:
    """Reasons of HARD flags only (soft heuristics are not asserted here)."""
    return [r for s, r in bt.detect(en, loc, locale, BLOCK) if s == "hard"]


class TestDetectPositive(unittest.TestCase):
    """Each known failure class from the Qwen/NLLB measurement must be caught."""

    def test_bare_zz_leak(self) -> None:
        self.assertTrue(any(r.startswith("leak") for r in hard("Open Saropa Workspace", "Saropa WorkspaceZZ offnen")))

    def test_question_mark_glyph_leak(self) -> None:
        self.assertTrue(any(r.startswith("leak") for r in hard("Sorts members — fast", "Ordnet Mitglieder ⁇ schnell")))

    def test_placeholder_shield_variant_leak(self) -> None:
        self.assertTrue(any(r.startswith("leak") for r in hard("Run check", "Pruefung _PH0_ ausfuehren")))

    def test_dropped_placeholder(self) -> None:
        self.assertTrue(any(r.startswith("placeholder") for r in hard("Kill All {name}", "Alle beenden")))

    def test_wrong_script(self) -> None:
        # Russian text in an Arabic file.
        self.assertIn("wrong-script", hard("Show more", "покажи больше", "ar"))

    def test_hallucinated_continuation(self) -> None:
        loc = "Aktualisieren: Das ist die Antwort auf eine Frage, die niemand gestellt hat und lang ist."
        self.assertTrue(any(r.startswith("blowup") for r in hard("Refresh", "Refresh " + loc)))

    def test_blocklist(self) -> None:
        self.assertTrue(any(r.startswith("blocklist") for r in hard("Enable file watching", "Dateibewertung aktivieren")))

    def test_empty(self) -> None:
        self.assertEqual(hard("Cancel", "  "), ["empty"])


class TestPortedChecks(unittest.TestCase):
    """Codicon, prompt-leak, loop, overlong, Urdu-letter and product-name checks."""

    def has(self, prefix: str, en: str, loc: str, locale: str = "de") -> bool:
        return any(r.startswith(prefix) for r in hard(en, loc, locale))

    def test_codicon_altered(self) -> None:
        self.assertTrue(self.has("placeholder:codicons", "$(check) Done", "$(haken) Fertig"))
        self.assertEqual(hard("$(check) Done", "$(check) Fertig"), [])

    def test_prompt_leak(self) -> None:
        self.assertTrue(self.has("prompt-leak", "Open", "Strikte Regeln:\n1. Nur die Zeichenfolge"))
        self.assertFalse(self.has("prompt-leak", "1. Open the file", "1. Datei offnen"))

    def test_word_and_cjk_loops(self) -> None:
        self.assertTrue(self.has("loop", "Line", "Linea Linea Linea Linea"))
        self.assertTrue(self.has("loop", "Version", "\u7248\u672c\u7248\u672c\u7248\u672c", "zh"))
        self.assertFalse(self.has("loop", "Line by line", "Zeile fur Zeile"))

    def test_overlong(self) -> None:
        en = "Run the selected shortcut in a terminal."
        self.assertTrue(self.has("overlong", en, "abcdefg " * 14))
        self.assertFalse(self.has("overlong", en, "Verknupfung im Terminal ausfuhren."))

    def test_urdu_letters(self) -> None:
        self.assertTrue(self.has("sindhi", "Remove", "\u067b", "ur"))
        self.assertTrue(self.has("arabic-letter", "Remove", "\u0643", "ur"))
        # The same Arabic letter is correct in an Arabic catalog.
        self.assertFalse(self.has("arabic-letter", "Remove", "\u0643", "ar"))

    def test_product_name_lost(self) -> None:
        self.assertTrue(self.has("product-name:GitHub", "Open on GitHub", "Auf Gitterknoten offnen"))
        self.assertEqual(hard("Open on GitHub", "Auf GitHub offnen"), [])


class TestLoadBlocklist(unittest.TestCase):
    def test_bare_list_and_object_shapes(self) -> None:
        with tempfile.TemporaryDirectory() as t:
            path = Path(t) / "blocklist.json"
            path.write_text("[]", encoding="utf-8")
            self.assertEqual(bt.load_blocklist(path), [])
            path.write_text(json.dumps({"entries": BLOCK}), encoding="utf-8")
            self.assertEqual(bt.load_blocklist(path), BLOCK)


class TestCli(unittest.TestCase):
    """main() against a throwaway extension tree and throwaway cache paths."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "src/i18n/locales").mkdir(parents=True)
        (self.root / "src/i18n/locales/en.json").write_text("{}", encoding="utf-8")
        (self.root / "package.nls.json").write_text("{}", encoding="utf-8")

    def run_main(self, *extra: str) -> int:
        with contextlib.redirect_stdout(io.StringIO()):
            return bt.main(["--ext", str(self.root), *extra])

    def test_default_out_uses_report_helper_under_ext(self) -> None:
        seen = []

        def helper(root: Path, name: str) -> Path:
            seen.append((root, name))
            return root / "reports" / name

        # Stand-in module: the real generator is never imported by this test.
        fake = types.SimpleNamespace(timestamped_report_path=helper)
        with mock.patch.dict(sys.modules, {"generate_locales": fake}):
            self.assertEqual(self.run_main(), 0)
        self.assertEqual(seen, [(self.root, "bad_translations.json")])
        written = self.root / "reports" / "bad_translations.json"
        self.assertEqual(json.loads(written.read_text(encoding="utf-8")), {})

    def test_purge_of_damaged_cache_keeps_the_backup(self) -> None:
        import mt_fallback as mt
        cache = self.root / "mt_strings.json"
        backup = self.root / "mt_strings.json.bak"
        cache.write_text("{ damaged", encoding="utf-8")
        backup.write_text('{"good": "backup"}', encoding="utf-8")
        # Both data paths and the failed-load set are redirected, so the real
        # cache is out of reach and no state leaks into other tests.
        with mock.patch.object(mt, "_CACHE_PATH", cache), \
                mock.patch.object(mt, "_PROVENANCE_PATH", self.root / "mt_provenance.json"), \
                mock.patch.object(mt, "_failed_loads", set()):
            with self.assertRaises(mt.CacheLoadError):
                self.run_main("--purge", "--out", "")
        self.assertEqual(backup.read_text(encoding="utf-8"), '{"good": "backup"}')
        self.assertEqual(cache.read_text(encoding="utf-8"), "{ damaged")


class TestDetectNegative(unittest.TestCase):
    """Correct translations must not be flagged (a false positive deletes good work)."""

    def test_clean_translation(self) -> None:
        self.assertEqual(hard("Show more", "Mehr anzeigen"), [])

    def test_placeholder_heavy_source_not_blowup(self) -> None:
        en = "{pkg} {to} needs {dep} {range}; shortcut pins {dep}"
        loc = "{pkg} {to} benotigt {dep} {range}; Verknupfung fixiert {dep}"
        self.assertEqual(hard(en, loc), [])

    def test_token_present_in_english_is_excused(self) -> None:
        self.assertEqual(hard("Use PH2 mode", "PH2-Modus verwenden"), [])

    def test_underscore_wrapped_token_excused_when_english_has_it(self) -> None:
        # Regex matches "_PH2_"; English only has "PH2" - must still be excused.
        self.assertEqual(hard("Use PH2 mode", "_PH2_ Modus verwenden"), [])

    def test_lone_acronym_kept_latin_not_wrong_script(self) -> None:
        # A correct ja/ar translation may keep a single acronym in Latin.
        self.assertEqual(hard("JSON", "JSON", "ja"), [])
        self.assertEqual(hard("URL", "URL", "ar"), [])

    def test_arabic_in_arabic_ok(self) -> None:
        self.assertEqual(hard("Show more", "عرض المزيد", "ar"), [])


class TestPruneBadCacheEntries(unittest.TestCase):
    """prune_bad_cache_entries drives real cache keys: only hard-flagged, non-manual,
    non-dictionary entries may be removed."""

    def setUp(self) -> None:
        import mt_fallback as mt
        self.mt = mt
        self._saved = dict(mt._provenance)
        mt._provenance.clear()

    def tearDown(self) -> None:
        self.mt._provenance.clear()
        self.mt._provenance.update(self._saved)

    def test_prunes_only_defective_entries(self) -> None:
        k = self.mt._cache_key
        cache = {
            k("de", "Show more", "qwen"): "Mehr anzeigen",           # clean -> kept
            k("de", "Disable X", "nllb"): "Deaktiviere XZZ",          # leak -> pruned
            k("de", "Cancel", "qwen"): "Abbrechen",                   # manual-protected below
            k("de", "Retry", "qwen"): "Wiederholen ZZ",               # leak but dictionary -> kept
        }
        self.mt._provenance[k("de", "Cancel", "qwen")] = "manual"
        texts = ["Show more", "Disable X", "Cancel", "Retry"]
        removed = bt.prune_bad_cache_entries(cache, "de", texts, {"Retry": "Wiederholen"})
        self.assertEqual(removed, 1)
        self.assertNotIn(k("de", "Disable X", "nllb"), cache)
        self.assertEqual(len(cache), 3)

    def test_manual_override_never_pruned_even_if_flagged(self) -> None:
        k = self.mt._cache_key("de", "Disable X", "qwen")
        cache = {k: "Deaktiviere XZZ"}
        self.mt._provenance[k] = "manual"
        self.assertEqual(bt.prune_bad_cache_entries(cache, "de", ["Disable X"], {}), 0)
        self.assertIn(k, cache)


if __name__ == "__main__":
    unittest.main()
