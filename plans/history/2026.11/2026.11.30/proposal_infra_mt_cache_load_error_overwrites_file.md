# BUG: saropa_workspace: cache and provenance loads return empty on a read error and the next save overwrites

Stub only. The full report and its status live in the translation hub.

- Hub ID: `saropa_workspace_infra_cache_load_error_returns_empty_then_overwrites.md`
- Full report: `d:\src\saropa_translate\bugs\qa_queue\saropa_workspace_infra_cache_load_error_returns_empty_then_overwrites.md`
- Severity: Critical
- Found: 2026-11-29, translation configuration audit (S0-W1 (plan section 0, standing rule 3))

**Status: Fixed** (2026-11-30). Unverified: covered by unit tests on temporary files only; no translation run was made.
