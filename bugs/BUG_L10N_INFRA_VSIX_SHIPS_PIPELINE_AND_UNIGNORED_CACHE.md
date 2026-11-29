# BUG (localization): saropa_workspace: the VSIX ships the translation pipeline, and cache and reports are not excluded

Filed by saropa_translate, the translation hub (ruling D35). The full report, its evidence and
its status live there; this file only points at it.

- Hub ID: `saropa_workspace_infra_vsix_ships_pipeline_and_unignored_cache`
- Full report: https://github.com/saropa/saropa_translate/blob/main/bugs/saropa_workspace_infra_vsix_ships_pipeline_and_unignored_cache.md
  (on the PC: `D:\src\saropa_translate\bugs\saropa_workspace_infra_vsix_ships_pipeline_and_unignored_cache.md`)
- File: `extension/.vscodeignore` and `.gitignore` (paths relative to `d:\src\saropa_workspace`)
- Locales: all
- Severity: High

## Summary

- workspace 2 (High): `saropa-workspace-2.13.0.vsix` holds 34 `scripts/i18n` entries including tests, plus `generate_translations.py`, `check_l10n_keys.py` and its test. `scripts/library` is runtime and must stay.
- workspace 3 (High): `extension/scripts/i18n/.cache/` is neither git-ignored (`git check-ignore` finds no rule) nor vsce-excluded; a first run would make the cache committable and packaged. saropa_lints records that this blocked Open VSX. The folder is empty today.
- workspace 4 (Medium): `extension/reports/` is git-ignored but not vsce-excluded; not observed in a VSIX.

Audit identifiers covered (`reports/config_audit_2026-11-29.md`): workspace 2, workspace 3, workspace 4.

Status is kept only in the full report. When this is fixed here, add the fixing commit to the
full report so the hub can close it.
