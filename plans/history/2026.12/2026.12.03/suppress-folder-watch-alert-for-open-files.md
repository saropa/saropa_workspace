# Folder watch alert shown for files already open

A folder or file watch raised its new or changed alert, with an Open button, for files that the window already had open. The alert offered an action with no purpose, for example immediately after a file was created and opened in VS Code.

## Root cause

`scanAndReport` in `extension/src/exec/folderWatchEngine.ts` raised the alert for every non-empty delta on an unmuted watch. `toastFolderDelta` in `extension/src/exec/folderWatchToast.ts` showed it without consulting editor tabs or visible editors.

## Change

- `withoutOpenFiles` in `folderWatchToast.ts` removes from a delta every file that is open in the window. A file is open when any tab group holds a tab for it (text, custom editor, notebook, or either side of a text or notebook diff) or a visible editor shows it. Only `file:` scheme URIs count, compared with the case rules of the local filesystem. Loaded documents without a tab or editor do not count.
- The folder watch engine applies the filter after the debounce and the scan, with no await between the check and the alert.
- The alert, its count and names, **Open** and **Dismiss** use the filtered delta. No alert is raised when the filtered delta is empty.
- The baseline and the unseen count are written from the unfiltered delta.
- The style guide records the rule for alerts that offer to open a file, and the changelog lists the fix under 2.15.1.
- Repository watch alerts are unaffected.

## Behavior

| Case | Before | After |
|---|---|---|
| One new or changed file, already open | Alert shown | No alert |
| Several files, some open | Alert counts and names all | Alert counts and names only the files not open |
| Several files, all open | Alert shown | No alert |
| File opened between detection and the alert | Alert shown | No alert for that file |
| Dismiss on a filtered alert | Not applicable | Marks only the named files as seen |
| Suppressed file on a later scan | Not applicable | Not announced again unless it counts as a new delta |
| Unseen count | Includes all detected files | Unchanged |

## Tests

Tests were added to `extension/src/test/folderWatchEngine.test.ts` for: a file opened while the debounce is pending, including no repeat on a later scan; open files across tab groups and visible editors, with the filtered count and Dismiss; a file on either side of a diff tab; and an open single-file watch.

The tests were not executed. They were audited by inspection only.

Inspection of the test files that reference the changed modules, symbols or alert wording found no assertion broken by the change:

- `folderWatchEngine.test.ts`: existing cases set no tabs or visible editors, so their deltas pass through unfiltered; both are reset after each case.
- `folderWatchToast.test.ts`: `toastFolderDelta` and `toastRepoItems` keep their signatures, messages and Open targets.
- `folderWatchCommands.test.ts`, `folderWatchRowCommands.test.ts`, `hubGridPanel.test.ts`: type-only import of the engine with a stand-in object.
- `wiringWatchers.test.ts`: checks only that the wired engine exposes the startup scan.

## Verification

- `tsc --noEmit` in `extension/` exited 0 on the change as first made. It was not run again after both sides of a diff were added and the matching test written, because free physical memory was below 4 GB.
- The behavior was not exercised in a running VS Code window.
- `README.md` holds no wording about folder watch alerts that needed a change.

## Follow-up: open files are marked seen

Opening a watched file now removes it from the unseen list of every folder or file watch that holds it. This supersedes the statements above that the unseen count is unchanged or written from the unfiltered delta without further clearing, and that the filter lives in `folderWatchToast.ts`.

- The open-file definition and path comparison moved to `extension/src/exec/folderWatchOpen.ts`, used by both the alert filter and the clearing.
- `FolderWatchEngine` listens for tab changes and visible-editor changes, and clears matching entries through `markSeenMany`, which repaints the counts. The listeners are disposed with the engine.
- After a scan records unseen files, the ones already open are cleared at once.
- Files left unseen by an earlier session and restored as tabs are cleared once when the deferred startup scan begins. Nothing runs during activation and no files are read for this.
- Disabled and out-of-scope watches are cleared too. Repository watches are skipped.
- A failed store write from a listener is written to the output channel.

| Case | Before | After |
|---|---|---|
| New or changed file already open when detected | Counted as unseen | Not left unseen |
| Unseen file opened later | Stays unseen until the watch is opened | Removed from every watch listing it |
| Unseen file restored as a tab at startup | Stays unseen | Removed after startup |
| Open file in a background tab changes on disk | Counted as unseen | Not left unseen, although the new content may not have been viewed |

Added tests cover clearing across two watches with a repository watch untouched, a visible editor, disposal, and the deferred startup pass; three earlier cases were updated for the new unseen counts, and the test stub gained the visible-editor change event. These tests were also not executed. The follow-up has not been type-checked, because free physical memory remained below 4 GB, and has not been exercised in a running VS Code window.

## Follow-up: merge editor, failure handling and lookup

- All file-scheme files of a three-way merge editor tab (result, base and both inputs) count as open.
- A failure to clear open files during a scan is written to the output channel, and the alert for the remaining files is still shown.
- Open paths are gathered once per pass into a set keyed by the same case rules as `pathEquals`.
- Added tests cover the merge editor tab, the logged failure, and an unseen entry outside an alert surviving **Dismiss**. These tests were not executed, and these changes have not been type-checked.

## Follow-up: changed files must be visible

This supersedes the earlier statements that any open tab suppresses or clears a changed file.

| File | Suppressed and not counted when | Pending entry cleared when |
|---|---|---|
| New | Open: a tab in any group, or a visible editor | It becomes open |
| Changed | Visible: the active tab of a group (including diff, merge and notebook inputs), or a visible editor | It becomes visible |

- The store records which unseen entries are new files with no later change. Every other unseen entry, including one stored by an earlier version, requires visibility.
- A background or restored tab does not clear a pending change on an unrelated tab or editor event or at startup. The active tab of each restored group is visible and does clear.
- Each file removed from an unseen count because it is open or visible writes an output-channel line naming the file and watch. A file left out of an alert while still counted writes a separate line. Nothing is written when nothing is cleared or suppressed.
- Tests cover a changed file in a background tab and its activation, a changed file in a visible diff, restored background tabs, a new file that changes again, and the log lines. These tests were not executed. `tsc --noEmit` in `extension/` exited 0 with all follow-ups in place, which supersedes the earlier statements that the follow-ups were not type-checked. Nothing was exercised in a running VS Code window.

Constraints:

- Visibility is read from the tab model. A group hidden by a maximized group, or a minimized window, still reports an active tab.
- A tool that replaces a file by deleting and recreating it across two scans makes it read as new, so a background tab then suppresses it.
- Restored tabs that the tab model lists only after the startup pass are handled by the next tab event.
- A file opened and closed before its detection is recorded stays unseen.

## Follow-up: stricter visibility and failure isolation

- A tab or document with unsaved edits does not count as visible.
- A changed file is visible only while the window has the focus; a window state change reruns the clearing. The `base` file of a merge editor counts as open but not visible.
- A path already unseen as a change is not marked new when it is detected as added, and the alert filter requires it to be visible.
- The open and visible files are read again after every pending write.
- A failed write is handled per watch, so the other watches are still cleared, and the output line names the watch and the files.
- Tests were added for unsaved edits, a regenerated pending change, tabs changing during a write, window focus, the merge `base` file and an isolated failure. The test stub gained window focus state and a dirty flag on the active tab. The tests were not executed. `tsc --noEmit` in `extension/` exited 0 with these changes in place.

## Follow-up: setting to turn off marking as seen

`saropaWorkspace.folderWatch.markSeenOnOpen` is a boolean that defaults to on.

| Behavior | On | Off |
|---|---|---|
| Alert for a file already had | Left out | Left out |
| That file in the unseen count | Removed | Kept |
| Output line | Removed from the unseen count | Left out of the alert |

- The setting is read in one function of the engine, on each use. A pass in progress stops when it is turned off, and turning it on runs a pass at once.
- Opening a watch and **Dismiss** mark files as seen regardless of the setting.
- The Saropa Settings panel lists it as a toggle in a **Watches** card; this supersedes the original panel omission. The panel writes the user-level value through its existing validated change message.
- Tests cover the off state and turning the setting back on. They were not executed.
- `tsc --noEmit` in `extension/` exited 0 with the setting in place.
- Constraint: the unseen list is shared across windows, so a window with the setting on can clear entries that a window with it off would keep.

## Follow-up: Saropa Settings toggle

- Tests: the panel's setting count is 37, and a case covers the toggle's card and saving it off. They were not executed. The toggle changes have not been type-checked, because free physical memory was below 4 GB.
- Pre-existing panel behavior that applies to the new toggle: the checkbox has no accessible name of its own, and the panel writes the user-level value, which a workspace-level value overrides.

## Known pre-existing issues left unfixed

- Concurrent scans of one watch can announce the same files twice (`scanAndReport` in `folderWatchEngine.ts`).
- **Dismiss** on an older alert can clear a newer unseen change to the same path (`markSeenMany`).
- **Open** on an alert can silently do nothing for a path outside the workspace or a deleted file.
- A settings file open under the `vscode-userdata:` scheme is not treated as open.
