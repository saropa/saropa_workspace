# BUG: flutter-sdk-repair restores and verifies in the extension folder, not the open project

**Status: Open**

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
| **Expected** | STEP 4 and STEP 5 run in the open project folder, which the extension now passes as the working directory (`$workspaceRoot`, fixed in [scripts_library_cwd_is_extension_folder.md](../plans/history/2026.11/2026.11.30/scripts_library_cwd_is_extension_folder.md)). |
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
