# BUG (localization): saropa_workspace: the runtime cannot show any translation

Filed by saropa_translate, the translation hub (ruling D35). The full report, its evidence and
its status live there; this file only points at it.

- Hub ID: `saropa_workspace_infra_runtime_loads_english_only`
- Full report: https://github.com/saropa/saropa_translate/blob/main/bugs/saropa_workspace_infra_runtime_loads_english_only.md
  (on the PC: `D:\src\saropa_translate\bugs\saropa_workspace_infra_runtime_loads_english_only.md`)
- File: `extension/src/i18n/l10n.ts` (lines 1-11) (paths relative to `d:\src\saropa_workspace`)
- Locales: all
- Severity: High

## Summary

`l10n.ts` imports only `en.json` and never reads `vscode.env.language`. Only `package.nls.<locale>.json` would take effect.

Audit identifiers covered (`reports/config_audit_2026-11-29.md`): workspace 1.

Status is kept only in the full report. When this is fixed here, add the fixing commit to the
full report so the hub can close it.
