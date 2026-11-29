# BUG (localization): saropa_workspace: 4-term brand shield, lint-extension prompt and empty curated data

Filed by saropa_translate, the translation hub (ruling D35). The full report, its evidence and
its status live there; this file only points at it.

- Hub ID: `saropa_workspace_mt_all_brand_prompt_and_dictionaries_uncurated`
- Full report: https://github.com/saropa/saropa_translate/blob/main/bugs/saropa_workspace_mt_all_brand_prompt_and_dictionaries_uncurated.md
  (on the PC: `D:\src\saropa_translate\bugs\saropa_workspace_mt_all_brand_prompt_and_dictionaries_uncurated.md`)
- File: `extension/scripts/i18n/mt_fallback.py` (49-54), `qwen_engine.py` (1145-1147), `dictionaries.py` (paths relative to `d:\src\saropa_workspace`)
- Locales: all
- Severity: Medium

## Summary

- workspace 6: the brand shield has 4 terms. Unshielded (English string counts): JSON 14, Android 9, Flutter 9, Saropa Lints 8, Markdown 8, Saropa Suite 7, Code Health 5, Dart 5, Claude 4, Git 4, npm 3, pubspec.yaml 2, Drift Advisor 1, Saropa Log Capture 1, Gradle 1, Firebase 1.
- workspace 7: the Qwen prompt still describes a Dart/Flutter lint-rules extension.
- workspace 8: `TRANSLATIONS`, `DO_NOT_TRANSLATE`, `COGNATES`, `english_allowed.json` and the blocklist are empty; `check_locale_garbage.py`, `locale_catalog_check.py` and `invented_phrases.json` are absent; the audit never opens shipped catalogs.

Audit identifiers covered (`reports/config_audit_2026-11-29.md`): workspace 6, workspace 7, workspace 8.

Status is kept only in the full report. When this is fixed here, add the fixing commit to the
full report so the hub can close it.
