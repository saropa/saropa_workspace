# BUG (localization): saropa_workspace: cache and provenance loads return empty on a read error and the next save overwrites

Filed by saropa_translate, the translation hub (ruling D35). The full report, its evidence and
its status live there; this file only points at it.

- Hub ID: `saropa_workspace_infra_cache_load_error_returns_empty_then_overwrites`
- Full report: https://github.com/saropa/saropa_translate/blob/main/bugs/saropa_workspace_infra_cache_load_error_returns_empty_then_overwrites.md
  (on the PC: `D:\src\saropa_translate\bugs\saropa_workspace_infra_cache_load_error_returns_empty_then_overwrites.md`)
- File: `extension/scripts/i18n/mt_fallback.py` (lines 118-125 and 199-208) (paths relative to `d:\src\saropa_workspace`)
- Locales: all
- Severity: Critical

## Summary

`load_mt_cache()` and `load_provenance()` swallow read and JSON errors with no message, and the next save replaces the file. No cache files exist in saropa_workspace today.

Same mechanism as the hub copy in `bugs/infra_cache_load_error_returns_empty_then_overwrites.md`; that report holds the shared analysis and suggested fix. This report tracks the saropa_workspace copy only.

Audit identifiers covered (`reports/config_audit_2026-11-29.md`): S0-W1 (plan section 0, standing rule 3).

Status is kept only in the full report. When this is fixed here, add the fixing commit to the
full report so the hub can close it.
