# BUG: flutter-sdk-repair restores and verifies in the extension folder, not the open project

**Status: Fixed**

<!-- Status values: Open → Investigating → Fix Ready → Closed -->

Created: 2026-11-30
Area: Scripts
File(s): `extension/scripts/library/flutter-sdk-repair/__main__.py` (`main`, STEP 0)
Severity: Wrong behavior
Extension version: 2.13.0

---

## Summary

`flutter-sdk-repair` ignores its working directory and changes into `Path(__file__).resolve().parent.parent`, a path inherited from the script's original location (`scripts/clean/` in another repository). In the bundled library that resolves to `<extension>/scripts`, inside the extension install. STEP 4 (`remove_path` of `pubspec.lock` and `.dart_tool`, then `flutter pub get`) and STEP 5 (`dart run custom_lint`) therefore run there, not in the user's project.

---

## Attribution Evidence

```bash
grep -n "parent.parent\|os.chdir\|invoke_command_or_exit" extension/scripts/library/flutter-sdk-repair/__main__.py
```

- `main`: `project_dir = script_dir.parent.parent` then `os.chdir(project_dir)`.
- `restore_dependencies` runs `flutter pub get` through `invoke_command_or_exit`, which calls `sys.exit(1)` on a non-zero exit.

Found by reading the code; not run (the script kills processes and deletes caches).

---

## Expected vs Actual

| | Behavior |
|---|---|
| **Expected** | STEP 4 and STEP 5 run in the open project folder, which the extension now passes as the working directory (`$workspaceRoot`, fixed in [scripts_library_cwd_is_extension_folder.md](scripts_library_cwd_is_extension_folder.md)). |
| **Actual** | They run in `<extension>/scripts`. `flutter pub get` finds no `pubspec.yaml` there and exits non-zero, so the script exits 1 after STEP 3: the global caches are already cleared, the project's dependencies are never restored and `custom_lint` is never verified. The rating notice (printed only when `custom_lint` passes) therefore never prints from a library run. |

---

## Why it is not fixed with the cwd fix

The direct fix is `project_dir = Path.cwd()` before any directory change. With it, STEP 4 deletes the user's `pubspec.lock` and `.dart_tool` in the open folder before `flutter pub get`. That is the script's documented intent, but deleting a committed `pubspec.lock` can change resolved dependency versions, and the open folder may not be a Flutter project at all. That needs an owner decision, not a silent behavior change.

---

## Suggested Fix

1. Resolve the project from `Path.cwd()` (set by the extension) at the start of `main`, before STEP 0.
2. Refuse to run STEP 4 and STEP 5 unless `pubspec.yaml` exists in that folder; print why and skip instead of exiting with the misleading "flutter pub get failed".
3. Decide whether to keep deleting `pubspec.lock` (perhaps only with a flag, or back it up first).
4. Compute `FLUTTER_TEMP_DIR` from the same project path rather than at import time.

---

## Finish Report (2026-11-30)

**Outcome:** fixed; partially verified. The script's real actions have not been run.

**Changes**

- `extension/scripts/library/flutter-sdk-repair/__main__.py`: the project is `Path.cwd()`; the path derived from `__file__` and the `os.chdir` are gone. The only remaining use of `__file__` is the `_shared` import path. The import-time `FLUTTER_TEMP_DIR` is replaced by `flutter_temp_dir(project_dir)`.
- `require_flutter_project` exits 1 when the folder has no `pubspec.yaml`, before the temp directory is created and before anything is killed, deleted or cleared. This refuses the whole run, not only STEP 4 and STEP 5 as the suggested fix proposed.
- `backup_pubspec_lock` copies `pubspec.lock` to `pubspec.lock.bak`, or `.bak.1`, `.bak.2` and so on when one exists, and the full path is printed. A failed copy removes any partial backup and exits 1 with `pubspec.lock` and `.dart_tool` untouched. By that point the global caches have already been cleared.
- `pubspec.lock` is still deleted after the backup, and `.dart_tool` is still deleted.
- The script docstring, the `scripts.flutterSdkRepair.description` string in `en.json` and the root `CHANGELOG.md` describe the behavior. `library.json` carries only keys and needed no change.

**Verified**

- Syntax compile of the script and JSON parse of `en.json`.
- A temporary harness imported the module with every destructive helper replaced by a recorder: `main` in a folder without `pubspec.yaml` exits 1 with no recorded call and no file created; no lock gives no backup; repeated backups never overwrite and keep the bytes; an unreadable lock and a failed write both exit 1 with nothing deleted and no partial backup; the success path backs up before the recorded deletions.
- A search of `extension/src/test` for the changed strings found no assertions.

**Not verified**

- A real run in a Flutter project (process termination, cache deletion, `flutter doctor`, `flutter pub get`, `custom_lint`, the rating notice). Tracked in [PLAN_rate_prompt_verification.md](../../../PLAN_rate_prompt_verification.md).
- macOS and Linux behavior.
- `npm test`, `tsc` and builds were not run.
