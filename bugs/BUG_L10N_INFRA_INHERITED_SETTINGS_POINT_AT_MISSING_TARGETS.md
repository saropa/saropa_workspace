# BUG (localization): saropa_workspace: inherited translation settings point at things that do not exist

Filed by saropa_translate, the translation hub (ruling D35). The full report, its evidence and
its status live there; this file only points at it.

- Hub ID: `saropa_workspace_infra_inherited_settings_point_at_missing_targets`
- Full report: https://github.com/saropa/saropa_translate/blob/main/bugs/saropa_workspace_infra_inherited_settings_point_at_missing_targets.md
  (on the PC: `D:\src\saropa_translate\bugs\saropa_workspace_infra_inherited_settings_point_at_missing_targets.md`)
- File: `extension/scripts/i18n/generate_locales.py` (312-325, ~670-690) (paths relative to `d:\src\saropa_workspace`)
- Locales: all
- Severity: Low

## Summary

The `--locales` help cites `plans/guides/EXTENSION_LOCALIZATION_GUIDE.md`, which is absent; the README has no coverage markers; no extension code reads `locale_coverage.json` (only `coverage_report.py` does).

Audit identifiers covered (`reports/config_audit_2026-11-29.md`): workspace 12.

Status is kept only in the full report. When this is fixed here, add the fixing commit to the
full report so the hub can close it.
