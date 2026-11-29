# BUG (localization): saropa_workspace: hard-coded Ollama settings and paths, Portuguese variant unnamed

Filed by saropa_translate, the translation hub (ruling D35). The full report, its evidence and
its status live there; this file only points at it.

- Hub ID: `saropa_workspace_engine_qwen_hardcoded_url_labels_and_paths`
- Full report: https://github.com/saropa/saropa_translate/blob/main/bugs/saropa_workspace_engine_qwen_hardcoded_url_labels_and_paths.md
  (on the PC: `D:\src\saropa_translate\bugs\saropa_workspace_engine_qwen_hardcoded_url_labels_and_paths.md`)
- File: `extension/scripts/i18n/qwen_engine.py` (71, 126, 1182-1183), `semantic_check.py` (30), `bad_translations.py` (195), `nllb_engine.py` (236-252) (paths relative to `d:\src\saropa_workspace`)
- Locales: all
- Severity: Low

## Summary

The audit states that these saropa_lints findings apply here (same code).

- lints 9: the prompt says "Portuguese" with no variant and `zh` carries no region. No translated catalogs exist.
- lints 14: Ollama URL written twice, `OLLAMA_HOST` not read, `num_ctx` 2048 and temperature 0.1 literals; the longest English string is 881 characters.
- lints 15: `D:\tmp\bad_translations.json` default and `<drive>\tools\meta_nllb` default.

Audit identifiers covered (`reports/config_audit_2026-11-29.md`): lints 9 (applies to workspace), lints 14 (applies to workspace), lints 15 (applies to workspace).

Status is kept only in the full report. When this is fixed here, add the fixing commit to the
full report so the hub can close it.
