# BUG: Bundled library scripts run in the extension folder, not the open project

**Status: Fixed**

<!-- Status values: Open → Investigating → Fix Ready → Closed -->

Created: 2026-11-30
Area: Scripts
File(s): `extension/src/exec/scriptRunner.ts` (`runLibraryScript`), `extension/src/exec/runPlanning.ts` (line ~152), `extension/src/exec/tokens.ts` (line ~29)
Severity: Wrong behavior
Extension version: 2.13.0

---

## Summary

Every bundled library script (`extension/scripts/library/library.json`) declares `"cwd": "$workspaceRoot"`, but an installed extension runs it with the working directory set to the script's own folder inside the extension install, not the user's open project. Scripts that work on the current directory (run-test, daily-report, dependency-report, flutter-sdk-repair, dart-process-clean) therefore look at the wrong folder.

---

## Attribution Evidence

```bash
grep -rn "workspaceRoot" extension/src/exec/runPlanning.ts extension/src/exec/tokens.ts extension/src/exec/scriptRunner.ts
```

**Handler:** `extension/src/exec/scriptRunner.ts` (`runLibraryScript`), called by `saropaWorkspace.runScript` (`extension/src/activation/wiringViews.ts`) and the launcher (`extension/src/views/launcherViewMessages.ts`, `handleLibraryScript`).
**Manifest declaration:** `extension/scripts/library/library.json` (`config.cwd`).
**Resolved command line:** `python "<extension>/scripts/library/<id>/__main__.py" ...` (cwd: `<extension>/scripts/library/<id>`).
**VS Code version / OS:** any; found by reading the code, not reproduced in a running host.

---

## Reproducer

1. Install the extension from the Marketplace and open a Flutter project.
2. Run "Run Flutter tests" (run-test) from the Scripts view.
3. Observe: the terminal opens in the extension's `scripts/library/run-test` folder, and `flutter test` runs there instead of in the project.

**Frequency:** Always, for an installed extension. In an Extension Development Host whose workspace contains this repo, the entry file is inside a workspace folder, so the bug is hidden.

---

## Expected vs Actual

| | Behavior |
|---|---|
| **Expected** | `$workspaceRoot` is the open project folder, and the script runs there. |
| **Actual** | `$workspaceRoot` is the script's own folder inside the extension install. |

---

## State / Flow Context

```text
runLibraryScript (exec/scriptRunner.ts)
  └─ runShortcut (exec/runner.ts)
      └─ planRun (exec/runPlanning.ts)
          └─ vscode.workspace.getWorkspaceFolder(<entry file uri>)  ← undefined: the entry lives in the extension folder
              └─ buildTokenMap (exec/tokens.ts): workspaceRoot falls back to dirname(entry file)
```

---

## Root Cause

`planRun` resolves `$workspaceRoot` from the workspace folder that contains the run target (`getWorkspaceFolder(uri)`). For a library script the run target is the entry file in the extension install, which belongs to no workspace folder, so `buildTokenMap` falls back to the file's own directory. `runLibraryScript` already requires an open folder but never hands it to the planner.

---

## Suggested Fix

`runLibraryScript` passes the open project folder as a run token (`workspaceRoot`) through the existing `extraTokens` channel of `runShortcut`, which `planRun` merges over the standard tokens. The project folder is the first workspace folder, the same rule recipe shell actions use (`firstWorkspacePath`).

---

## Fix

Implemented as suggested in `extension/src/exec/scriptRunner.ts`; covered by `extension/src/test/scriptRunner.test.ts` ("runLibraryScript runs the script in the open project folder, not the extension folder"). Not run in an installed extension yet.

---

## Finish Report (2026-11-30)

- Fix: `runLibraryScript` (`extension/src/exec/scriptRunner.ts`) reads the first workspace folder once, null-checked at its use, and passes it to `runShortcut` as the `workspaceRoot` run token through `RunShortcutOptions.extraTokens`. `planRun` merges it over the standard tokens, so the manifest's `"cwd": "$workspaceRoot"` resolves to the open project.
- The same run also sets `SAROPA_WORKSPACE_PROJECT_FILE` (the project config file, configured location first, then an existing legacy one) for the scripts' rating opt-out. Later removed together with the script rating notice.
- Test: `extension/src/test/scriptRunner.test.ts`, "runLibraryScript runs the script in the open project folder, not the extension folder" (extension and project in separate temp folders; asserts the terminal cwd, the env var and one counted use). Audited by inspection only; not run.
- Not verified: an installed (Marketplace) extension running a library script in a real project.
- Related, not covered by this fix: `flutter-sdk-repair` changes directory itself to a path inside the extension. Filed as [flutter_sdk_repair_project_dir_is_extension_folder.md](flutter_sdk_repair_project_dir_is_extension_folder.md).
