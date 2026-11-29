# BUG (localization): saropa_workspace: no translation validation gate, and the audit can be ignored or skipped

Filed by saropa_translate, the translation hub (ruling D35). The full report, its evidence and
its status live there; this file only points at it.

- Hub ID: `saropa_workspace_infra_no_translation_gate`
- Full report: https://github.com/saropa/saropa_translate/blob/main/bugs/saropa_workspace_infra_no_translation_gate.md
  (on the PC: `D:\src\saropa_translate\bugs\saropa_workspace_infra_no_translation_gate.md`)
- File: `scripts/modules/_audit.py` (181-199), `scripts/modules/_workflow.py` (67-107, 264-289, 351) (paths relative to `d:\src\saropa_workspace`)
- Locales: all
- Severity: Medium

## Summary

- workspace 9 (Medium): no translation validation at publish or in hooks, no `.github` folder, `core.hooksPath` unset; the publish audit checks only that used English keys exist.
- workspace 10 (Medium): publish audit failures can be ignored, and publish-existing runs no audit.
- workspace 11 (Low): `verify_locales.py` discovers locales from disk; with none it reports OK and a missing expected locale is never detected.

Audit identifiers covered (`reports/config_audit_2026-11-29.md`): workspace 9, workspace 10, workspace 11.

Status is kept only in the full report. When this is fixed here, add the fixing commit to the
full report so the hub can close it.
