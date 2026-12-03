# PROPOSAL: Publish script commits uncommitted work in logical groups

**Status: Open**

<!-- Status values: Open → Accepted → In Progress → Closed -->

Created: 2026-12-03
Type: Tooling
Related area: Scripts

---

## Summary

`scripts/publish.py` should itself commit all uncommitted project changes as part of a release, grouped logically, each commit with an expressive message.

---

## Motivation

Owner request: "note that the publish script should be doing this", said immediately after asking "git commit the whole project logically". Grouped commits during release remove that manual step and keep unrelated work out of the release commit.

---

## Behavior

### Current behavior

From reading the source (not verified by running it):

- Git work lives in `scripts/modules/_git_ops.py`; `scripts/publish.py` (lines 96-100) imports only the rebase helpers from it, and the pipeline is in `scripts/modules/_workflow.py`.
- A `full` publish first runs `sync_with_remote` (`_workflow.py` lines 361-364). Only when the branch is behind `origin/main` and the tree is dirty, it runs `git stash -u`, rebases, and pops the stash (`_git_ops.py` lines 281-305, 308-339).
- After version resolution, `check_working_tree` (`_workflow.py` line 394; `_git_ops.py` lines 342-353) lists up to 20 `git status --porcelain` lines as "going into the release commit". It does not block, prompt, or group.
- After the store publish succeeds (`_workflow.py` lines 415-424), `git_commit_release` (`_git_ops.py` lines 356-380) strips the "(unreleased)" marker from the version heading, runs `git add -A` (line 369), and makes one commit with the fixed subject `chore: release vX.Y.Z` and no body (line 374). It then creates tag `vX.Y.Z` and pushes `HEAD` and the tag (lines 375-377).
- Result: every dirty and untracked non-ignored file is swept into that single release commit, whatever it contains.
- If the pipeline aborts before the "Git + release" step, `git_commit_release` is not reached. The `package`, `dry-run`, `audit`, `publish-existing` and `ci-fallback` modes do not call it.
- Release commit `ea43ccc` (`chore: release v2.15.1`) contains only `CHANGELOG.md` and `extension/package.json`. Unverified: that no other files were dirty when the script ran.

### Proposed behavior

- During a release, the script commits all uncommitted project changes, split into logical groups, each with an expressive subject and body.
- The `chore: release vX.Y.Z` commit then holds only the release edits (version and changelog).

---

## Edge Cases

1. **Grouping rule** (by directory, change type, changelog section, or operator input) — needs decision.
2. **Headless mode** — messages and groups must be produced without stdin, or the run must stop with the dirty file list; needs decision.
3. **Timing** — today the commit happens after the store publish, so the package is built from uncommitted files. Committing the work groups before build and package needs decision.
4. **Stuck-rebase diagnosis** — `_diagnose_rebase_conflict` (`_git_ops.py` lines 57-101) relies on the release commit touching only `CHANGELOG.md` and `extension/package.json`; a narrower release commit matches that assumption.

---

## Alternatives Considered

Committing manually before running the publish script. This is the step the request asks the script to take over.

---

## Decision

---

## Implementation Notes

---

## Commits
