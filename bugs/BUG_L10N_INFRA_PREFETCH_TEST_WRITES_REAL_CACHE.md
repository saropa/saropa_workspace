# BUG (localization): saropa_workspace: test_parallel_prefetch.py can write the real provenance file

Filed by saropa_translate, the translation hub (ruling D35). The full report, its evidence and
its status live there; this file only points at it.

- Hub ID: `saropa_workspace_infra_prefetch_test_writes_real_cache`
- Full report: https://github.com/saropa/saropa_translate/blob/main/bugs/saropa_workspace_infra_prefetch_test_writes_real_cache.md
  (on the PC: `D:\src\saropa_translate\bugs\saropa_workspace_infra_prefetch_test_writes_real_cache.md`)
- File: `extension/scripts/i18n/tests/test_parallel_prefetch.py` (lines 22-49) and `extension/scripts/i18n/mt_fallback.py` (lines ~981-988) (paths relative to `d:\src\saropa_workspace`)
- Locales: all
- Severity: Critical

## Summary

The test mocks `save_mt_cache` and `save_provenance` but redirects no path. In its 40-string and 200-string cases the parallel checkpoint calls `_stream_dict_to_json(_PROVENANCE_PATH, ...)` directly, which writes the real `.cache/mt_provenance.json` with dummy keys. Found by code reading; the test was not run. The saropa_lints copy of this test damaged its real file and now redirects the paths.

Audit identifiers covered (`reports/config_audit_2026-11-29.md`): S0-W2 (plan section 0, standing rule 2).

Status is kept only in the full report. When this is fixed here, add the fixing commit to the
full report so the hub can close it.
