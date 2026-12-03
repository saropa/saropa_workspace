# PROPOSAL: Publish script commits uncommitted work in logical groups

**Status: Open (needs decision)**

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

### Not fixed: unsafe without owner decisions (2026-12-03)

Reviewed against `scripts/modules/_git_ops.py` (`check_working_tree`, `git_commit_release`) and `scripts/modules/_workflow.py` (full-publish pipeline). No code was changed; the proposal moved from `bugs/` to `plans/`.

Consequences that make an automatic fix unsafe today:

- **Messages cannot be honest.** A deterministic grouper sees only paths and change types, not intent. It can write "update 4 files in extension/src/views" but not why. A feature that spans `extension/src`, `extension/src/test` and `CHANGELOG.md` gets split into path groups, so each commit's message misdescribes its content and the intermediate commits do not build on their own.
- **Shared files mix release edits with work edits.** `CHANGELOG.md` holds both the work's `[Unreleased]` entries and the version heading the release rewrites; `extension/package.json` can hold both a dependency change and the version bump. Whole-file staging puts the work into the release commit or the version bump into a work commit. Splitting them needs hunk-level staging (`git apply --cached` on parsed diffs), which is not a contained change and can drop or misattribute lines.
- **Timing changes what ships or what is recorded.** Committing after the store publish (where `git add -A` runs today) records grouped commits for code that was already published from an uncommitted tree. Committing before build changes the order of `sync_with_remote`'s stash/rebase path and leaves local commits behind when a later gate aborts.
- **Headless runs have no message source.** With no stdin, the script must either invent generic messages (fails the expressive-message requirement) or stop with the dirty-file list (changes today's never-block behavior of `check_working_tree`).

Decisions needed from the owner:

1. Message source: operator-written (a messages file or prompt per group), path-generated generic text, or refuse to publish a dirty tree.
2. Grouping rule: by directory, by change type, by changelog section, or by operator assignment.
3. Treatment of `CHANGELOG.md` and `extension/package.json` when both work and release edits are present: hunk-split, or require the work to be committed first.
4. Timing: commit groups before the build (so the package matches a commit) or at the current post-publish point.
5. Headless behavior: stop with the dirty-file list, or commit with generated messages.

The lowest-risk option is a gate: a full publish stops before the build when the tree has changes outside the version-sync files and lists them, leaving grouping to the operator. It still needs decision 5 because it changes current headless behavior.

---

## Implementation Notes

---

## Commits
