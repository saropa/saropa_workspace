# BUG (localization): saropa_workspace: translation validators lack the codicon check and other checks

Filed by saropa_translate, the translation hub (ruling D35). The full report, its evidence and
its status live there; this file only points at it.

- Hub ID: `saropa_workspace_infra_validator_checks_missing`
- Full report: https://github.com/saropa/saropa_translate/blob/main/bugs/saropa_workspace_infra_validator_checks_missing.md
  (on the PC: `D:\src\saropa_translate\bugs\saropa_workspace_infra_validator_checks_missing.md`)
- File: `extension/scripts/i18n/verify_locales.py` and `bad_translations.py` (paths relative to `d:\src\saropa_workspace`)
- Locales: all
- Severity: High

## Summary

- workspace 5 (High): no codicon check while 112 English strings contain `$(...)`.
- workspace divergence: `bad_translations.py` lacks the prompt-leak, loop, overlong, invented-phrase, Urdu and product-name checks that saropa_lints has.
- lints 13 as inherited: the wrong-script check covers 12 non-Latin locales only; the blocklist here is empty.

Audit identifiers covered (`reports/config_audit_2026-11-29.md`): workspace 5, workspace divergence paragraph (bad_translations checks), lints 13 (applies to workspace).

Status is kept only in the full report. When this is fixed here, add the fixing commit to the
full report so the hub can close it.
