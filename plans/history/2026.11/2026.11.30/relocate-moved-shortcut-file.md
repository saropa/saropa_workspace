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

## Limits

- The result limit applies before ranking; past 5000 same-named files in one folder, the nearest file can be absent.
- A project shortcut cannot be re-pointed into a nested workspace folder.
- Shortcut ids are not guaranteed unique: they are random and not checked. A hand-copied project file can repeat an id across folders or scopes, and the store looks shortcuts up by id; the bulk offer leaves such shortcuts out.
- A bulk list longer than a notification holds is confirmed in a dialog, which blocks the Try Again toast until answered.
- The scheduler does not check that a file exists before an unattended run.
- A retried run does not keep the force flag of "Run anyway", so the single-instance guard applies again.
- Search honors only its own exclude list, not the `search.exclude` setting.
- Try Again does not carry a run-location override (a forced background run).
- The single-file check on open, peek and run still treats any stat error as missing.

## Verification

- `tsc -p ./ --noEmit` passed before the review fixes. It was not run on the review fixes: free physical memory was under the 4 GB floor.
- Unit tests were added or updated but not run.
- Cancel behavior of the real `findFiles` and the changed test stubs are checked by reading, not by running.
- Not checked in a running editor.
