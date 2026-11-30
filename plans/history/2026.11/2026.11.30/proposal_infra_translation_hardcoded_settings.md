# BUG: saropa_workspace: hard-coded local model server settings and paths, Portuguese variant unnamed

Stub only. The full report and its status live in the translation hub.

- Hub ID: `saropa_workspace_engine_hardcoded_url_labels_and_paths.md`
- Full report: `d:\src\saropa_translate\bugs\qa_queue\saropa_workspace_engine_hardcoded_url_labels_and_paths.md`
- Severity: Low
- Found: 2026-11-29, translation configuration audit (lints 9 (applies to workspace), lints 14 (applies to workspace), lints 15 (applies to workspace))

**Status: Fixed** (2026-11-30). Unverified: no live server call was made with the new endpoint or options. The default engine model folder is unchanged.
