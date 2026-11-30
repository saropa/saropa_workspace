"""Regression tests for the locale-generation placeholder/brand shield.

Run from this directory (imports resolve against the i18n scripts)::

    python -m unittest test_mt_fallback -v

or from the repository root::

    python extension/scripts/i18n/tests/test_mt_fallback.py

These pin the contract that prevented two shipped i18n bugs (2026-05-20):
  * "Saropa" transliterated into local scripts in 124 locale strings, and
  * shield-sentinel residue ("q0q") leaking into 67 translated strings while
    the loose placeholder check counted them as "translated".
All cases here are pure-function — no network / no machine translation.
"""

from __future__ import annotations

import os
import sys
import unittest

# The i18n scripts import each other by bare module name (``from dictionaries
# import ...``), so they expect their own directory on sys.path. Add it here so
# the test runs regardless of the caller's cwd.
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import mt_fallback as mt  # noqa: E402 — path injected above


class TestShieldRoundTrip(unittest.TestCase):
    def test_placeholder_round_trip(self) -> None:
        masked, holders = mt.shield_placeholders("of {total} total")
        self.assertNotIn("{total}", masked)  # shielded, not raw
        self.assertEqual(mt.unshield_placeholders(masked, holders), "of {total} total")

    def test_brand_is_shielded_and_restored(self) -> None:
        # "Saropa" must be masked so MT never sees the literal brand, then
        # restored verbatim — never transliterated.
        masked, holders = mt.shield_placeholders("Saropa Findings Dashboard")
        self.assertNotIn("Saropa", masked)
        self.assertEqual(
            mt.unshield_placeholders(masked, holders), "Saropa Findings Dashboard"
        )

    def test_brand_and_placeholder_together(self) -> None:
        src = "Saropa Package Dashboard v{version}"
        masked, holders = mt.shield_placeholders(src)
        self.assertNotIn("Saropa", masked)
        self.assertNotIn("{version}", masked)
        self.assertEqual(mt.unshield_placeholders(masked, holders), src)

    def test_brand_only_shield_leaves_braces_raw(self) -> None:
        # The raw-brace fallback path shields the brand but leaves {tokens} raw.
        masked, holders = mt._shield_brand_only("Saropa needs {target}")
        self.assertNotIn("Saropa", masked)
        self.assertIn("{target}", masked)
        self.assertEqual(mt.unshield_placeholders(masked, holders), "Saropa needs {target}")

    def test_multiword_product_name_shielded_as_unit(self) -> None:
        # "Saropa Workspace" must be masked whole — neither half visible to MT —
        # so the engine cannot translate the "Workspace" word. The longest-first
        # ordering also has to win: bare "Saropa" must NOT mask the "Saropa"
        # inside the phrase and strand a raw "Workspace".
        masked, holders = mt.shield_placeholders("About Saropa Workspace today")
        self.assertNotIn("Saropa", masked)
        self.assertNotIn("Workspace", masked)
        self.assertEqual(
            mt.unshield_placeholders(masked, holders), "About Saropa Workspace today"
        )

    def test_tool_brand_names_shielded(self) -> None:
        # Tool/proper-noun brands that MT had been transliterating ("VS Kodu")
        # must round-trip verbatim.
        for src in ("follow VS Code display", "open GitHub repo"):
            masked, holders = mt.shield_placeholders(src)
            self.assertEqual(mt.unshield_placeholders(masked, holders), src)


class TestSentinelIntegrity(unittest.TestCase):
    def test_intact_when_all_present(self) -> None:
        masked, holders = mt.shield_placeholders("a {x} b {y}")
        self.assertTrue(mt._sentinels_intact(masked, len(holders)))

    def test_not_intact_when_sentinel_dropped(self) -> None:
        # Simulate MT stripping one sentinel: integrity must fail so the result
        # is rejected rather than restored into garbage.
        masked, holders = mt.shield_placeholders("a {x} b {y}")
        damaged = masked.replace(mt._sentinel(0), "", 1)
        self.assertFalse(mt._sentinels_intact(damaged, len(holders)))


class TestResidueDetection(unittest.TestCase):
    def test_detects_legacy_and_current_residue(self) -> None:
        # "ZZ" (digits/closing half dropped), "_PH0_" and "ПХ0" are leaks seen in
        # shipped locales that the original "ZZ\d+ZZ" pattern let through.
        for poisoned in (
            "Cannot reach q0q {target}", "v{version} ZZ3ZZ", "x ﷐ y",
            "Fehler ZZ bei {name}", "Ошибка _PH0_ здесь", "Hata ПХ0 burada",
        ):
            self.assertTrue(mt._SHIELD_RESIDUE_RE.search(poisoned), poisoned)

    def test_residue_excused_when_source_contains_it(self) -> None:
        # English that legitimately contains "ZZ" must not be rejected forever.
        self.assertFalse(mt._has_residue("Use ZZ mode", "ZZ-Modus verwenden"))
        self.assertTrue(mt._has_residue("Use mode", "Modus ZZ verwenden"))

    def test_clean_strings_not_flagged(self) -> None:
        for clean in ("normal {count} text", "Iraq is here", "pizzazz"):
            self.assertIsNone(mt._SHIELD_RESIDUE_RE.search(clean), clean)


class TestCacheValueIsClean(unittest.TestCase):
    def test_accepts_clean_translation(self) -> None:
        self.assertTrue(mt._cache_value_is_clean("Cannot reach {target}", "Erreur {target}"))

    def test_rejects_placeholder_loss(self) -> None:
        self.assertFalse(mt._cache_value_is_clean("Cannot reach {target}", "Erreur"))

    def test_rejects_sentinel_residue(self) -> None:
        self.assertFalse(mt._cache_value_is_clean("Cannot reach {target}", "Erreur q0q {target}"))

    def test_rejects_transliterated_brand(self) -> None:
        # Source has the brand; a cached value missing it means MT transliterated
        # it (e.g. "ساروبا") and must be re-fetched.
        self.assertFalse(mt._cache_value_is_clean("Run Saropa Workspace", "تشغيل ساروبا ووركسبيس"))

    def test_accepts_brand_preserved(self) -> None:
        self.assertTrue(mt._cache_value_is_clean("Run Saropa Workspace", "تشغيل Saropa Workspace"))

    def test_rejects_leaked_no_think_directive(self) -> None:
        self.assertFalse(mt._cache_value_is_clean("run", "تشغيل /no_think"))

    def test_rejects_leaked_endoftext_token(self) -> None:
        self.assertFalse(mt._cache_value_is_clean("run", "실행 <|endoftext|>"))

    def test_rejects_leaked_inst_tag(self) -> None:
        self.assertFalse(mt._cache_value_is_clean("run", "[INST] exécuter"))

    def test_rejects_leaked_im_start(self) -> None:
        self.assertFalse(mt._cache_value_is_clean("run", "<|im_start|>запуск"))


class TestShouldSkip(unittest.TestCase):
    def test_skips_pure_brand(self) -> None:
        self.assertTrue(mt.should_skip_machine_translate("Saropa"))
        self.assertTrue(mt.should_skip_machine_translate("Saropa "))

    def test_skips_single_letter_label(self) -> None:
        # "L{line}" — MT only renames {line}->{Linie}; keep the English label.
        self.assertTrue(mt.should_skip_machine_translate("L{line}"))

    def test_skips_brand_plus_placeholders_and_separators(self) -> None:
        # Brand + {tokens} + punctuation only: nothing translatable, so MT echoes
        # the source and the audit flags it Missing forever. Skip instead.
        for s in ("Saropa Workspace: {message}", "Saropa Workspace {label}: {from} -> {to}"):
            self.assertTrue(mt.should_skip_machine_translate(s), s)

    def test_skips_emoji_placeholder_only(self) -> None:
        for s in ("⚠ {size}", "🔴 {size}"):
            self.assertTrue(mt.should_skip_machine_translate(s), s)

    def test_skips_placeholder_punctuation_only(self) -> None:
        for s in (
            "{category} ({count})", "{symbol} ({count})", "{a} / {b}",
            "{x}-{y}", "({label})", "{label}: {size}", "{version} — {date}",
        ):
            self.assertTrue(mt.should_skip_machine_translate(s), s)

    def test_does_not_skip_emoji_with_words(self) -> None:
        self.assertFalse(mt.should_skip_machine_translate("✓ Added authentication for {name}"))

    def test_skips_ascii_symbol_placeholder(self) -> None:
        for s in ("* {count}", "# {items}", "+ {name}"):
            self.assertTrue(mt.should_skip_machine_translate(s), s)

    def test_does_not_skip_real_phrases(self) -> None:
        for s in (
            "of {total} total",
            "Saropa Workspace Dashboard",
            "Cannot reach {target}",
            "{count} shortcuts pinned",
            "(from {source})",
            "v{version} or later",
            "added {name}",
        ):
            self.assertFalse(mt.should_skip_machine_translate(s), s)


class TestExpandedBrandShield(unittest.TestCase):
    """The shield list now carries this extension's real product and tool names."""

    def test_sibling_product_names_masked_as_units(self) -> None:
        # Full names must win over bare "Saropa" and over their short forms, so
        # no translatable half ("Advisor", "Capture", "Suite") reaches MT.
        src = "Install Saropa Log Capture, Saropa Lints, or Saropa Drift Advisor in Saropa Suite"
        masked, holders = mt.shield_placeholders(src)
        for word in ("Saropa", "Lints", "Capture", "Advisor", "Suite"):
            self.assertNotIn(word, masked)
        self.assertIn("Saropa Drift Advisor", holders)
        self.assertEqual(mt.unshield_placeholders(masked, holders), src)

    def test_git_does_not_match_inside_github(self) -> None:
        # Letter-boundary matching: "GitHub" is one term, never "Git" + "Hub".
        masked, holders = mt.shield_placeholders("Open on GitHub after a Git push")
        self.assertEqual(holders, ["GitHub", "Git"])

    def test_windows_stays_translatable(self) -> None:
        # "Windows" is also the catalog's word for GUI windows, so it is not shielded.
        masked, holders = mt.shield_placeholders("Windows")
        self.assertEqual((masked, holders), ("Windows", []))

    def test_pure_format_name_is_skipped(self) -> None:
        for s in ("JSON", "Markdown", "Saropa HubGrid"):
            self.assertTrue(mt.should_skip_machine_translate(s), s)


class _TempCacheFiles(unittest.TestCase):
    """Redirects both data files into a temp dir so no case touches the real cache."""

    def setUp(self) -> None:
        import tempfile
        from pathlib import Path
        from unittest import mock

        tmp = tempfile.TemporaryDirectory()
        # Registered first so it runs last, after the patches are undone.
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.cache_path = self.dir / "mt_strings.json"
        self.prov_path = self.dir / "mt_provenance.json"
        for name, value in (
            ("_CACHE_DIR", self.dir),
            ("_CACHE_PATH", self.cache_path),
            ("_PROVENANCE_PATH", self.prov_path),
            ("_provenance", {}),
            # A fresh set so a refusal recorded here never leaks into other tests.
            ("_failed_loads", set()),
        ):
            patcher = mock.patch.object(mt, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)


class TestCacheLoadErrors(_TempCacheFiles):
    """A damaged data file aborts the load and is never overwritten."""

    def test_missing_cache_loads_empty(self) -> None:
        self.assertEqual(mt.load_mt_cache(), {})

    def test_missing_provenance_loads_empty(self) -> None:
        mt.load_provenance()
        self.assertEqual(mt._provenance, {})

    def test_valid_cache_loads(self) -> None:
        self.cache_path.write_text('{"de:x": "y"}', encoding="utf-8")
        self.assertEqual(mt.load_mt_cache(), {"de:x": "y"})

    def _assert_load_refused(self, path, content: bytes, loader) -> None:
        path.write_bytes(content)
        with self.assertRaises(mt.CacheLoadError) as ctx:
            loader()
        # The message names the file so the operator knows what to fix.
        self.assertIn(str(path), str(ctx.exception))
        self.assertEqual(path.read_bytes(), content)

    def test_bad_json_cache_raises_and_file_untouched(self) -> None:
        self._assert_load_refused(self.cache_path, b'{"de:x": ', mt.load_mt_cache)

    def test_non_object_cache_raises(self) -> None:
        self._assert_load_refused(self.cache_path, b'["a", "b"]', mt.load_mt_cache)

    def test_invalid_utf8_cache_raises(self) -> None:
        self._assert_load_refused(self.cache_path, b'{"a": "\xff"}', mt.load_mt_cache)

    def test_unreadable_cache_raises(self) -> None:
        # A directory at the file's path makes read_text fail with an OSError.
        self.cache_path.mkdir()
        with self.assertRaises(mt.CacheLoadError):
            mt.load_mt_cache()

    def test_bad_provenance_raises_and_keeps_memory(self) -> None:
        mt._provenance["k"] = "manual"
        self._assert_load_refused(self.prov_path, b"not json", mt.load_provenance)
        # Cleared only after a good read, so in-memory records survive.
        self.assertEqual(mt._provenance, {"k": "manual"})

    def test_save_refused_after_swallowed_load_error(self) -> None:
        # A caller that catches the error and saves anyway must not destroy the file.
        damaged = b'{"de:x": '
        self.cache_path.write_bytes(damaged)
        self.prov_path.write_bytes(damaged)
        with self.assertRaises(mt.CacheLoadError):
            mt.load_mt_cache()
        with self.assertRaises(mt.CacheLoadError):
            mt.load_provenance()
        with self.assertRaises(mt.CacheLoadError):
            mt.save_mt_cache({})
        with self.assertRaises(mt.CacheLoadError):
            mt.save_provenance()
        self.assertEqual(self.cache_path.read_bytes(), damaged)
        self.assertEqual(self.prov_path.read_bytes(), damaged)

    def test_save_allowed_after_file_is_fixed(self) -> None:
        self.cache_path.write_text("[]", encoding="utf-8")
        with self.assertRaises(mt.CacheLoadError):
            mt.load_mt_cache()
        self.cache_path.write_text("{}", encoding="utf-8")
        self.assertEqual(mt.load_mt_cache(), {})
        mt.save_mt_cache({"de:x": "y"})
        self.assertEqual(mt.load_mt_cache(), {"de:x": "y"})


class TestDoNotTranslatePassthrough(unittest.TestCase):
    def test_every_shipped_locale_gets_the_passthrough(self) -> None:
        # With no curated locale sections, the old merge looped over nothing and
        # every DO_NOT_TRANSLATE entry was dead.
        import dictionaries

        for locale in mt.LOCALE_TO_GOOGLE:
            for keyword in dictionaries.DO_NOT_TRANSLATE:
                self.assertEqual(dictionaries.TRANSLATIONS[locale].get(keyword), keyword)


if __name__ == "__main__":
    unittest.main()
