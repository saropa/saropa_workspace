# BUG: saropa_workspace: test_parallel_prefetch.py can write the real provenance file

Stub only. The full report and its status live in the translation hub.

- Hub ID: `saropa_workspace_infra_prefetch_test_writes_real_cache.md`
- Full report: `d:\src\saropa_translate\bugs\qa_queue\saropa_workspace_infra_prefetch_test_writes_real_cache.md`
- Severity: Critical
- Found: 2026-11-29, translation configuration audit (S0-W2 (plan section 0, standing rule 2))

**Status: Fixed** (2026-11-30). Unverified: nothing beyond the test run, which left the real cache folder empty (that run also redirected the cache paths itself).
