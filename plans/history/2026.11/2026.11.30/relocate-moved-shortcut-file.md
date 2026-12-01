# Re-pointing a shortcut whose file moved

A shortcut whose file moved offered only a manual file picker, and several run-style actions did not check that the file existed. The first version of the project search then had gaps: Try Again lost one-off run values, remote names stayed percent-encoded, some real locations were never searched, and some outcomes were silent or reported the wrong cause.

## What changed

### The feature

- One helper, `extension/src/commands/missingShortcut.ts`, reports a missing file for open, peek, run, drop-run and the file operations.
- The warning offers Search Project: same-named files are searched, a single hit is confirmed, several are listed nearest the old location first, the path is saved through the store and Try Again is offered.
- Pure search logic is in `extension/src/utils/movedFileSearch.ts`.

### Follow-up fixes

- Try Again keeps override args, cwd, env and remembered prompt values (see Review fixes). This is done in one place, so every retry site gets it. A retried run also clears the repeat-invocation guard.
- Global and remote shortcuts search and rank on the decoded URI path.
- An excluded folder name that the old path already ran through is not excluded.
- The per-folder result limit is 5000 (was 500), and reaching it is reported.
- Project shortcut results from a nested workspace folder are dropped, and results are de-duplicated by URI.
- A refused save distinguishes a target outside the workspace folder from a shortcut that no longer exists.
- Automatic and recipe shortcuts are not offered Relocate.
- Simulate Run, Run with... and Use as Template check that the file exists before prompting.
- Canceling the Relocate dialog reports that the shortcut was not changed.
- The search is cancellable; canceling reports that the shortcut was not changed.
- Test stubs: brace exclude globs, innermost nested workspace folder, a cancellation token for progress tasks, decoded paths for non-file URIs.

### Hardening

- Dismissing the "no file found" message reports that the shortcut was not changed.
- Actions get a shortcut's file through `existingFileUri`; `resolveUriGuard.test.ts` fails when a new direct `resolveUri` call appears.
- The pick list shows the 200 nearest matches, states both counts and ends with a by-hand entry.
- Folder-relative paths are computed from URI paths, both in the search and in the store.
- A canceled search is discarded whether it resolves or rejects.

### Bulk re-point

- Logic is in `extension/src/commands/siblingRepoint.ts`: after a re-point, other missing file shortcuts from the same old folder with a same-named file in the new folder are offered in one confirmation, saved through the store, reported by name, with Undo.
- The Try Again offer is raised first and does not wait on this one.

### Review fixes

- `refresh()` called during a running pass resolves only after the pending pass completes, and `settled()` lets a caller wait out a running pass before looking a shortcut up.
- A global path outside the searched folder no longer lifts any search exclusion.
- Try Again starts from the stored shortcut and lays over it only the one-off command, args, cwd and env; Run with... saves over the stored run settings. A shortcut removed meanwhile is reported.
- Before each bulk write the old location is checked again; a file that is back is skipped and named.
- Undo writes back the exact stored string through `restoreShortcutPath`.
- A save that throws after writing counts as saved, so Undo covers it.
- Only a file-not-found error counts as missing in the bulk offer.

### Missing, unreachable and shared ids

- Scheduled, startup and scheduled-routine runs check the file first, skip, log, and notify without waiting (`unattendedFile` in `missingShortcut.ts`).
- Only a file-not-found error counts as missing (`extension/src/utils/diskState.ts`); other errors are reported with their reason and offer no re-point.
- Shared ids are detected after load and after each store change, announced once per session, and repaired only on request (`extension/src/model/sharedIds.ts`, `extension/src/commands/sharedIdRepair.ts`), with Undo.
- The occurrence a lookup returns keeps the id: active project before global, lowest order first; inactive sets last.
- References by id (trigger, prerequisite, routine member) stay with the keeper, except those in the same list as a renamed copy that does not hold the keeper, which follow that copy. Run history, remembered prompts, branch bindings, the boot sequence and keybindings stay with the keeper.
- Writes by id are refused for a shared id through one guard (`refuseSharedId`, `unlessShared`): the editing commands, panel saves, planner and status bar schedule edits, the board's daily-report switch, drag moves, every Remove path, and Rename, Delete and Lock File. The expiry sweep keeps such a shortcut and logs it.
- A second shortcut with a shared id no longer arms a second timer.

### Second review fixes

- Auto and recipe shortcuts are not counted as shared and are never refused.
- A path that runs through a file counts as missing.
- A scheduled shortcut fires once at a time; after the file check, the shortcut is read again and closing, pause, switch-off, re-point and the run guard are re-checked.
- A choice on a missing-file notification applies only while the shortcut keeps its path and the file is still missing.
- Resolving waits for a running refresh, and an unresolvable path holds its one prompt until the warning closes.
- Lock File uses the same missing / unreachable split as the other file actions.
- Undo reports an unreadable shortcuts file as not restored and offers Undo again; an unreadable file is logged once per folder and error until it reads again.

### Hardening: scheduling and shared rows

- The per-id guard covers only the check and the launch. The launched slot is held in memory until the run ends and saves `lastRun`; persisted data is as before. An `allowConcurrent` shortcut arms its next slot at launch; others skip a slot while their own run is unfinished.
- A fire that meets a run in progress is marked `busy`; catch-up does not publish it as a failure and does not repeat a slot already running.
- The store records each cached object's owning folder, so a row's open, run and resolve use its own copy. The click dispatcher carries the row for a shared id. Id-only surfaces (Launcher, Go to, Planner, Schedule screen, keybinding by id) refuse through `refuseSharedId`.
- A fire time for a shared id is saved to every scheduled copy; outcome and report only in the folder that ran. The timers and both startup passes pick one copy per id (`scheduledCopies`).
- Shared rows get a unique tree id (a repeated id is rejected by the tree), a warning word and icon, a `SharedId` context-value suffix allowed by every row menu clause, and `saropaWorkspace.repairSharedIds`.

### Third review fixes

- Try Again refuses through `refuseSharedId` when the id became shared after the new path was saved.
- A fire time that cannot be saved to another copy is logged; it throws only for the copy that ran. A thrown fire is logged, shown by name and does not end the startup or missed pass, the "Run now" offer or a timer.
- Timers are armed from `scheduledCopies`, the same copy a fire reads.
- Saving a fire time and any project write by id waits for a running refresh, and the folder comes from `folderOf`.
- Auto and recipe rows whose id repeats across same-named folders add the folder URI to the tree id.
- A scheduled fire raises the missing / unreachable notification only after the close, pause, switch-off, re-point and run guard checks pass.

### Fourth hardening and last-run error

- Try Again and the missing-file choices match by owning folder and path (`sameShortcut`), and refuse when an id that was shared this session leaves two candidates.
- A fire time that cannot be saved is also kept in extension storage (`model/heldRunTimes.ts`) and laid over the shortcut on each refresh.
- `folderOf` returns nothing for a folder no longer open. Writes through `writableFolder` report it; Undo of an expiry does the same.
- Fire-time and by-id field writes run through one queue (`inTurn`): writes released by one refresh pass could otherwise overwrite each other. No refresh pass awaits a queued write or `settled()`, so neither can deadlock.
- The menu parity test covers both views and every row value. A one-off Node comparison of HEAD and working-tree clauses (46 changed, 45066 checks) differs only in Repair being absent from the Recipes view.
- The last scheduled-run error is shown in the row hover (`exec/scheduleErrors.ts`). The hover is a plain string, so no Markdown escaping applies.

### Fifth review fixes

- The scheduled-run error is cleared only on a tracked success or a dispatch with no noted failure; an empty or not-ready routine notes a failure.
- The error key uses the owning folder even after it closes (`homeUri`).
- Recipe seeding records each object's owning folder.
- `sameShortcut` requires the same id, or one a repair or its Undo gave that shortcut (`followRenames`).
- `removeShortcut` and `restoreShortcut` return whether they wrote; callers report success only then.
- Only a global shortcut falls back to the first folder's branch.
- Repair and Undo carry held run times and schedule errors to the new id and back.
- Every project-file read-modify-write in the store and the repair runs through `inTurn`, which first waits out a refresh.

## Limits

- The write queue is per window. Creating a missing shortcuts file during a refresh stays outside it, since queued writes wait for the refresh.
- A background run still being watched across a repair settles its error under the old id.
- A URL action with no URL still reports a dispatch, so a scheduled one clears the error line.
- A terminal or external scheduled run reports no outcome, so a successful start clears the error line.
- A held run time is keyed by folder URI, so moving the folder drops it.
- The result limit applies before ranking; past 5000 same-named files in one folder, the nearest file can be absent.
- A project shortcut cannot be re-pointed into a nested workspace folder.
- Until shared ids are repaired, only the first scheduled copy's schedule runs. Triggers, prerequisites, routine members, the boot sequence, run history and the missing-file flag still go by id.
- Two folders holding the same shortcuts file (two worktrees of one repository) are reported as sharing ids once in each session until repaired.
- The tree's missing-file flag still treats any stat error as missing.
- A bulk list longer than a notification holds is confirmed in a dialog, which blocks the Try Again toast until answered.
- Run-on-save, watch-link, chain and idle runs use the manual run path: the prompt is non-modal, and repeated triggers can raise it repeatedly.
- A retried run does not keep the force flag of "Run anyway", so the single-instance guard applies again.
- Search honors only its own exclude list, not the `search.exclude` setting.
- Try Again does not carry a run-location override (a forced background run).

## Verification

- `tsc -p ./ --noEmit` passed before the review fixes. It was not run on the review fixes: free physical memory was under the 4 GB floor.
- Unit tests were added or updated but not run.
- Cancel behavior of the real `findFiles` and the changed test stubs are checked by reading, not by running.
- Not checked in a running editor.
- `tsc -p ./ --noEmit` passed on the missing, unreachable and shared-id changes; `extension/src/test/sharedIdRepair.test.ts` and the other test edits were not run.
- `tsc -p ./ --noEmit` passed on the second review fixes. The tests added or updated for them were not run.
- `tsc -p ./ --noEmit` passed on the scheduling and shared-row hardening. Its tests (`sharedIdRows.test.ts` and the additions to the scheduler, menu and tree-item tests) were not run; the menu-clause parity check alone was evaluated against the manifest with Node.
- `tsc -p ./ --noEmit` (tests included) passed on the third review fixes. The tests added for them were not run.
- `tsc -p ./ --noEmit` (tests included) passed on the fourth hardening and the last-run error line. The tests added or updated for them were not run.
- `tsc -p ./ --noEmit` (tests included) passed on the fifth review fixes. `storeWriteSafety.test.ts` and the other test edits were not run.
