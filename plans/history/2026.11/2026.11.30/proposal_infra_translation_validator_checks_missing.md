# BUG: saropa_workspace: translation validators lack the codicon check and other checks

Stub only. The full report and its status live in the translation hub.

- Hub ID: `saropa_workspace_infra_validator_checks_missing.md`
- Full report: `d:\src\saropa_translate\bugs\qa_queue\saropa_workspace_infra_validator_checks_missing.md`
- Severity: High
- Found: 2026-11-29, translation configuration audit (workspace 5, workspace divergence paragraph (bad_translations checks), lints 13 (applies to workspace))

**Status: Fixed** (2026-11-30). Open item: the wrong-script check covers only some locales and the blocklist is empty. No invented-phrase check was added. Unverified: the new checks have not run against real translated catalogs.
