# PROPOSAL: Align the rating prompt with the shared Saropa prompt, and add a notice to bundled scripts

**Status: Closed (implemented; verification open in [PLAN_rate_prompt_verification.md](../../../PLAN_rate_prompt_verification.md))**

> **Superseded (2026-11-30):** this design was replaced by a simpler behavior: one information message with Rate on Marketplace and Rate on Open VSX, shown once at the first activation after install or update, with no use counting, no deferral and no script notice. See `extension/src/activation/ratePrompt.ts` and [STYLEGUIDE.md section 4.1b](../../../guides/STYLEGUIDE.md).

<!-- Open → Accepted → In Progress → Closed -->

Created: 2026-11-29
Type: UX improvement
Related area: Execution / Scripts

---

## Summary

Change the existing rating prompt to the behavior shared by all published Saropa extensions, and print a suppressible rating notice after each bundled library script succeeds.

---

## Motivation

Published: yes. Marketplace: a gallery-sourced install of 2.13.0 is present on the maintainer's machine. Open VSX: `scripts/modules/_publish.py:116-122` publishes there with `OVSX_PAT_SAROPA_WORKSPACE`. The live store listings were not queried.

| Aspect | Current | Required |
|---|---|---|
| Counts | activations (`extension/src/extension.ts:305`) | successful manual shortcut runs |
| First prompt | 10th activation (`extension/src/activation/ratePrompt.ts:9`) | 2nd successful use |
| Message | `ratePrompt.message` (`extension/src/i18n/locales/en.json:3148`) | new wording below, with listing and issues links |
| Buttons | `Rate It` / `Remind Later` / `No Thanks` (`en.json:3149-3151`) | `Rate on Marketplace` / `Rate on Open VSX` / `Not now` / `Don’t ask again` |
| Open VSX | absent | review button |
| Defer interval | 15 activations (`ratePrompt.ts:12`) | 10 uses |
| Stacked toasts | possible only across activations or windows | in-flight guard (per window) |

Current code: `extension/src/activation/ratePrompt.ts` (pure logic), `activationOffers.ts:199-279` (URL constant and toast), re-export in `activationHelpers.ts:21`, import and call in `extension.ts:46` and `extension.ts:305`, tests in `extension/src/test/ratePrompt.test.ts`.

---

## Trigger

**Event:** the 2nd successful shortcut run started by the user.

### `source` cannot identify a user run

`source === "manual"` is not usable as the test. `RunSource` (`exec/telemetry.ts:14`) has only `manual` and `scheduled`, `runShortcutCommand` has no `source` parameter, and every automatic path below reaches it (or `runShortcut`) with the default `manual`:

| Automatic path | Where it launches |
|---|---|
| Chain follower, system-event and idle triggers | `exec/chainRunner.ts:187` |
| Run-on-save | `activation/activationHelpers.ts:156` |
| Watch-link run on save | `activation/activationHelpers.ts:210` |
| Branch-set run on checkout | `exec/branchSets.ts:159` |
| Overnight health run | `commands/boardOvernight.ts:117` |
| Boot sequence members | `commands/bootSequence.ts:148` |
| Routine members, including members of a **scheduled** routine | `commands/shortcutExecution.ts:332-333` (`runMember`) |

A chain that follows a scheduled run is also `manual`. Without a change, scheduled and follower runs count.

**Required:** a separate "this run counts as a use" flag, not a new `RunSource` value (telemetry and tree rows consume `RunSource`; run history is out of scope).

- `runShortcutCommand` defaults to counting. The routine `runMember` hook passes "do not count".
- The `executeCommand("saropaWorkspace.runPin", …)` callers in the table above cannot pass a flag: `regShortcut` (`commands/registerHelpers.ts:31-36`) forwards only the first argument. Add an internal, non-contributed command (for example `saropaWorkspace.runPinAuto`) and point those callers at it. Do not read a second argument on `runPin`: tree context menus pass the selection there.
- Forward the flag through `handleAlreadyRunning`'s re-runs and both background retry closures (`exec/runner.ts:91`, `exec/actionRunner.ts:200`).
- `runShortcut` already takes four parameters; carry the flag in an options object.

### User paths that must count

| User gesture | Route |
|---|---|
| Run command, Run Now, tree double-click, launcher webview, planner and schedule screens, schedule status bar, Run Selected, Run Any, Run by Id, Run Top N (keybindings), release board lint/test run | `runShortcutCommand` (directly or through `runPin` / `runPinById`) |
| Single click on a URL shortcut; Run button on the recipe info dialog | `runShortcutCommand` (`commands/shortcutOpen.ts:120`, `commands/shortcutPeek.ts:109`) |
| Run With, Run With Overrides, Run with Last Parameters, "Run prerequisite", "Run anyway" / "Stop and re-run" | `runShortcutCommand` |
| Drag a file onto a shortcut | `runShortcutOnDroppedFile` → `runShortcut` (bypasses `runShortcutCommand`) |
| Script library (Scripts view, launcher, quick pick) | `runLibraryScript` → `runShortcut` (bypasses `runShortcutCommand`) |

### Where success is known

The hook belongs where each path learns its outcome. `commands/shortcutExecution.ts:112` (after `await runAction(shortcut)`) is **not** a usable call site: `runAction` resolves after a background spawn (double count with `recordRunEnd`, and failed runs count), resolves normally after a failed report run, a failed `command` action (`runVsCommand` catches), failed macro steps and a failed routine, and counts a routine on top of its members.

| Path | Count when | Where |
|---|---|---|
| File run, terminal or external | dispatched (exit not tracked) | `exec/runner.ts:158`, after `await dispatchPlan(...)`, **only when `plan.location !== "background"`** |
| Background run (file or shell action) | `outcome === "success"` | `recordRunEnd`, `exec/backgroundRunner.ts:42` |
| Shell action, terminal | dispatched | `runShellAction`, after `runInTerminal` (`exec/actionRunner.ts:185`) |
| Shell action with `reportFile` | `code === 0` | `writeReportAndRecord` (`exec/actionRunner.ts:231`); does not go through `recordRunEnd` |
| `url` action | `openExternal` returned `true` | `runAction`; the return value is ignored today |
| `command` action | the command did not throw | `runVsCommand` must report failure; today success and failure can both return `undefined` |
| `macro` action | no step threw | `runMacro` must report whether a step failed |
| `routine` action | once for the routine, when no member failed | `runRoutine` (`exec/routineRunner.ts`); members never count |

None of `runInBackground`, `runShellAction` or `writeReportAndRecord` receives `source` or any equivalent today (`runAction` has `source` but does not pass it to `runShellAction`). The flag must be threaded into them. It defaults to "do not count" there, so the Mobile Remote Control panel, which calls `runShellAction` directly (`views/remoteControl/remoteControlActions.ts:165`), stays out unless it opts in.

`runInExternal` catches launch failures and returns, so a failed external launch still reaches `runner.ts:158`. Have it return a boolean and count only on `true`.

Early returns that already exclude a use: annotation row, repeat within 500 ms, already-running dialog, blocked prerequisite, missing file, not-runnable file (opened instead), canceled input prompt.

`exec/` modules have no `ExtensionContext`. Inject the hook once at activation (the `setRoutineHooks` pattern) or expose an event that the activation layer subscribes to.

Remove the activation-time call at `extension.ts:305`.

---

## Required behavior

Reference implementation: `D:\src\saropa_lints\extension\src\ratePrompt.ts` (called from `extension\src\extension.ts:1014`). It already has an in-flight guard (`promptInFlight`, held across counting and the toast, so uses made while the toast is open are not counted). Copy the flow, with the wording below.

**Message** (one localized string; the two URLs are passed as `{storeUrl}` and `{issuesUrl}` parameters so translators cannot alter them):

> Finding Saropa Workspace helpful? A quick rating or review helps other developers find it, and it really motivates the people building it. Every one counts! If it could be more helpful, please raise an issue report. [View the store page](https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace) · [Report an issue](https://github.com/saropa/saropa_workspace/issues)

"View the store page" is the plain listing URL, not the review tab. "Report an issue" is this repository's GitHub issues page.

**Buttons, in this order:** `Rate on Marketplace`, `Rate on Open VSX`, `Not now`, `Don’t ask again`

**URLs** (extension id `saropa.saropa-workspace`):

| Use | URL |
|---|---|
| Inline "View the store page" link | https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace |
| `Rate on Marketplace` | https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace&ssr=false#review-details |
| `Rate on Open VSX` | https://open-vsx.org/extension/saropa/saropa-workspace/reviews |
| Inline "Report an issue" link | https://github.com/saropa/saropa_workspace/issues |

**Rules**

1. Count successful real uses of the main feature (see "Trigger"). Activation does not count.
2. First prompt on the 2nd successful use: show when `useCount >= 2 + deferrals * 10`.
3. `Rate on Marketplace` or `Rate on Open VSX`: store `dismissed = true`, open that review URL. Never ask again.
4. `Don’t ask again`: store `dismissed = true`.
5. `Not now`, or the toast closed without a choice: `deferrals + 1`, and set `useCount = 2 + (new deferrals - 1) * 10`, so the next prompt is on the 10th following use. Without the reset, a count that has run past the threshold (a toast left unanswered across reloads) makes the prompt return early.
6. When `dismissed` is true, return before counting or showing.
7. State lives in `context.globalState`: `saropaWorkspace.rate.dismissed`, `saropaWorkspace.rate.useCount`, `saropaWorkspace.rate.deferred`. It is per machine: the extension calls `setKeysForSync` nowhere. No existing command resets it (`resetRunHistory` clears only run histories).
8. Only one toast at a time per window: hold an in-memory flag from before the first `await` until the choice is handled, release it in `finally`, and ignore (do not count) uses while it is set.
9. Fire-and-forget; a failure in the prompt never affects the feature that triggered it.
10. Clicking either inline link does not resolve the toast and cannot be detected, so it changes no state. Only the buttons and closing the toast do.
11. A reload or quit while the toast is unresolved writes nothing; the next counted use prompts again.

**Opt-out setting:** no general proactive-nudge setting exists. `saropaWorkspace.suggestions.enabled` and `suggestPinnedTab.enabled` govern pin suggestions only. The reference's `upgradePackNudge.enabled` check has no equivalent here; drop it.

**Localization:** `l10n()` with keys in `extension/src/i18n/locales/en.json` (the only runtime locale file). Replace the four `ratePrompt.*` strings.

**Style guide:** `plans/guides/STYLEGUIDE.md` section 4.1b conflicts with this proposal: it requires a three-way choice with "Remind Later", a log line for every activation, and a counter that increments even after dismissal. Rewrite 4.1b in the same change (four buttons, use-based count, no counting after dismissal). Keep one output-channel line per counted use (count, threshold, shown or hidden) and keep the pure decision logic in `ratePrompt.ts`.

## Migration of stored state

| Existing key | Meaning | Action |
|---|---|---|
| `saropaWorkspace.ratePrompt.dismissed = true` | chose `Rate It` or `No Thanks` | treat as `saropaWorkspace.rate.dismissed = true` |
| `saropaWorkspace.ratePrompt.nextPromptAt` set | chose `Remind Later` or closed the toast | start with `rate.deferred = 1`, `rate.useCount = 2` (next prompt on the 10th following use) |
| `saropaWorkspace.ratePrompt.activationCount` | activation count | ignore |

The `nextPromptAt` row applies only while no `rate.*` key exists, so it runs once. Check the old dismissed flag before any counting or showing, so nobody who opted out is asked again. The old keys are read only by `maybePromptForRating`.

Side effect to check: `maybeNotifyAiContextDefaultChange` (`activationOffers.ts`) treats empty `globalState.keys()` as a fresh install. The removed activation counter was one of the keys that made `globalState` non-empty after the first session; a test of that notice must not depend on it.

The replaced `maybePromptForRating` calls `createOutputChannel("Saropa Workspace")` on every activation (`activationOffers.ts:243`); use the shared `getOutputChannel()`.

---

## CLI

The extension has no `bin` entry. It ships a script library in `extension/scripts/library/` (not excluded by `.vscodeignore`), manifest `library.json`. The scripts run **in place** from the extension install folder; no command copies them into a user project. `_shared/` exists (`saropa_branding.py`) and ships beside them. The notice applies to all seven:

| Script | Entry point | Arguments today | `--help` / `--dry-run` / confirmation | Exit behavior that matters |
|---|---|---|---|---|
| organize-output | `organize-output/__main__.py:40` (`main`) | argparse, required `folder` | yes / yes / none | 2 on refusal or bad folder |
| device-connect | `device-connect/__main__.py:166-202` (`_run`) | argparse (`add_help=False`), `--action` | hand-written / no / pip install consent | 130 on Ctrl+C, 1 on exception; **menu failures return normally, exit 0** (`require_adb` failure, for one) |
| dart-process-clean | `dart-process-clean/__main__.py:241` (`main`) | argparse | yes / yes / yes (the manifest passes `--yes`) | **0 on aborted confirmation**, on dry run, on non-Windows; kill failures are not detected |
| run-test | `run-test/__main__.py:71` (`main`) | raw `sys.argv`, all forwarded | forwarded to `flutter test` / no / none | returns the `flutter test` exit code |
| daily-report | `daily-report/__main__.py:740` (module-level block) | none read | **none: `--help` runs the script** / no / two `input()` prompts | **report write errors are caught, exit 0** |
| flutter-sdk-repair | `flutter-sdk-repair/__main__.py:522` (`main`) | none read | **none: `--help` runs the repair** / no / none | `sys.exit(0 or 1)` inside `main` by the `custom_lint` result |
| dependency-report | `dependency-report/__main__.py:609` (`main`) | argparse | yes / no / prompts with `-i`, and "open the report" | failed fetches and upgrade steps still return 0 |

Exit code alone does not mean success. Each script calls the helper explicitly at its success point; do not use `atexit` or an exit-code wrapper. Success points: dart-process-clean after the kill summary and the "nothing to clean" returns (never after dry run, abort or non-Windows); device-connect needs `debug_connect.connect.main` to return an outcome first; daily-report after the report is written; flutter-sdk-repair before `sys.exit`, only when `custom_lint_ok`.

**Notice** (STDERR, at most 4 lines, only after a successful run; STDOUT unchanged):

```text
Finding Saropa Workspace helpful? A quick rating or review helps other developers find it, and it really motivates the people building it. Every one counts! https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace
Review: https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace&ssr=false#review-details or https://open-vsx.org/extension/saropa/saropa-workspace/reviews
If it could be more helpful, please raise an issue report: https://github.com/saropa/saropa_workspace/issues
Turn off: --no-rate-prompt, or "rate_prompt": false in .saropa/saropa-workspace.json
```

**Suppression**

- `--no-rate-prompt` accepted by every script: add it to the three argparse parsers (organize-output, dart-process-clean, dependency-report) and to device-connect's; strip it in `run-test` before arguments are forwarded (`run-test/__main__.py:74`); add a `sys.argv` check to daily-report and flutter-sdk-repair, which read no arguments.
- `"rate_prompt": false` at the top level of the project's `.saropa/saropa-workspace.json` (and the legacy `.vscode/saropa-workspace.json`). Missing or unreadable file, or non-object JSON: print the notice, never fail the script.
- A Python script cannot read the `saropaWorkspace.configDir` VS Code setting. For library runs, the extension passes the resolved project file path in an environment variable (set by `buildScriptShortcut` / `runLibraryScript`); a hand-launched script falls back to `.saropa/` then `.vscode/` under the launch directory. Resolve the path before the script changes directory (flutter-sdk-repair calls `os.chdir`).
- The working directory of a library run is not the user's project. `$workspaceRoot` resolves from the script's own path (`exec/runPlanning.ts:152`), and a file outside every workspace folder falls back to its own directory (`exec/tokens.ts:29`), so an installed extension runs each script with cwd = that script's folder. Found by reading the code; not run. The environment variable above must therefore carry the open workspace folder's path, not rely on cwd.
- No notice for: non-zero exit, Ctrl+C, `--help`, `--dry-run`, an aborted confirmation.

**The extension erases unknown top-level keys.** `readProjectFileOn` (`extension/src/model/shortcutProjectFile.ts:135-196`) rebuilds the object from known fields, and every store write is read-then-`writeProjectFileOn` (line 224), including automatic ones such as recipe repair. Add an optional `rate_prompt?: boolean` to `ProjectShortcutsFile` (`shortcutFile.ts`) and copy it in `readProjectFileOn` only when it is a boolean, so files without it gain no key; the writer serializes the whole object and needs no change. `emptyProjectShortcutsFile` omits it. No other code rebuilds this object: the legacy-folder migration writes the parsed JSON as is, `editConfig.ts` writes only when no file exists, set switching mutates in place, and export/import use their own shape through the store. An unparseable file reads as empty, which is existing behavior. An older installed extension version still drops the key.

**Shared helper and `syncFrom`:** put the text and suppression check in one helper under `extension/scripts/library/_shared/`, imported with the same `sys.path` insert and `try`/no-op fallback that daily-report, dart-process-clean, dependency-report and flutter-sdk-repair already use (add it to organize-output, device-connect and run-test). `checkScriptSync` (`extension/src/model/scriptLibrary.ts:131`) compares the whole content of each entry file (`__main__.py` only, not `_shared` or subpackages) with its `syncFrom` path. State on the maintainer's machine, 2026-11-30: all seven already differ or are missing.

| Script | `syncFrom` source | State |
|---|---|---|
| device-connect | `D:\src\contacts\scripts\build\debug_connect.py` | missing |
| organize-output | `D:\src\contacts\reports\organize_reports.py` | exists; a 48-line wrapper around a different module |
| dart-process-clean | `D:\src\contacts\scripts\clean\dart_process_clean.py` | exists; differs |
| run-test | `D:\src\contacts\scripts\test\run_test.py` | exists; differs |
| daily-report | `D:\src\contacts\scripts\report\daily_report.py` | exists; differs |
| flutter-sdk-repair | `D:\src\contacts\scripts\clean\flutter_sdk_repair.py` | exists; differs |
| dependency-report | `D:\src\contacts\scripts\report\dependency_report.py` | exists; differs |

Editing a bundled copy therefore changes no drift result. The `D:\` paths ship in `library.json`, so on a machine without them `Refresh Scripts` reports all seven as drifted.

---

## Edge Cases

1. **Chain, trigger, routine or boot follower** — an automatically launched shortcut never adds a use.
2. **Script run from a shortcut** — the script prints its notice and the run also counts as a use. A terminal run counts at dispatch even if the script then fails.
3. **Routine** — one use for the whole routine, and none when it was scheduled.
4. **Project `rate_prompt: false`** — suppresses the script notice only, not the extension toast.
5. **Two windows** — each has its own in-flight flag, so both can show a toast.

---

## Acceptance criteria

- [ ] No prompt on activation, install or reload alone. (`extension.test.ts`, written, not run)
- [ ] No prompt after the 1st successful use; prompt after the 2nd. (`ratePromptFlow.test.ts`, `extension.test.ts`, written, not run)
- [ ] Failed or canceled uses do not count (background, report, `command`, `macro`, `url` and routine paths each tested). (`runUseCounting.test.ts`, written, not run)
- [ ] One user action counts at most once (background file run, background shell action and routine tested). (`runUseCounting.test.ts`, written, not run)
- [ ] Scheduled runs and every automatic path in "Trigger" do not count (tested through the real launch commands). Implemented. Tested: `runPinAuto` through the activated extension, scheduled `runAction` / `runShortcut`, routine members; boot sequence, branch set, run on save and watch link tests assert they launch `runPinAuto`. Chain, system-event and idle routing tested in `chainRunner.test.ts`; overnight pinned by the call-site scan in `runUseCounting.test.ts`. All written, not run.
- [ ] Message text and four button labels match this report exactly in English; all are localized strings. (`ratePromptFlow.test.ts`, written, not run)
- [ ] "View the store page" opens the plain listing page, "Report an issue" opens the GitHub issues page, and each rate button opens its own review URL. Rate buttons tested (`ratePromptFlow.test.ts`); the inline links need an Extension Development Host check.
- [ ] Either rate button, or `Don’t ask again`, means no prompt ever again, including after restart and update. (`ratePromptFlow.test.ts`, written, not run)
- [ ] `Not now` and closing the toast each bring the prompt back on the 10th following use, not before. (`ratePromptFlow.test.ts`, written, not run)
- [ ] A second qualifying use while the toast is open shows no second toast. (`ratePromptFlow.test.ts`, written, not run)
- [ ] Unit tests cover threshold, deferral, dismissal and both migration rows; users with the old `dismissed` flag are never prompted. (`ratePrompt.test.ts`, `ratePromptFlow.test.ts`, written, not run)
- [ ] Toast seen in an Extension Development Host (screenshot), light and dark theme, both links rendered as links.
- [ ] Each of the seven scripts prints the notice on STDERR after success only, with byte-identical STDOUT. Implemented; the shared helper was run in isolation (STDERR only, 4 lines, every suppression case); the scripts' real actions were not run.
- [ ] `--no-rate-prompt` and `"rate_prompt": false` each suppress it. (helper checked in isolation, every suppression case; not checked in a real script run)
- [ ] `rate_prompt` survives an extension rewrite of the project file (tested). (`shortcutStore.test.ts`, `shortcutProjectFile.test.ts`, written, not run)
- [x] `STYLEGUIDE.md` section 4.1b updated.
- [x] `[Unreleased]` entry in the repo-root `CHANGELOG.md`.

---

## Open questions (owner)

| Question | Recommended answer |
|---|---|
| `syncFrom` for the edited entries: change the canonical sources, or drop it? | Drop `syncFrom` from all seven; the bundled copies are already the diverged originals. |
| Boot sequence run by the user (prompt or command): count it? | No. Members stay automatic; no extra hook. |
| Mobile Remote Control adb command: a use? | No. It runs catalog data, not a shortcut. |
| URL shortcut opened by single click: a use? | Yes. It is the same run path. |
| Library runs use the script folder as cwd: fix under this proposal? | No. File a separate bug and fix it first; the notice work passes the workspace path explicitly either way. |
| device-connect: change `debug_connect` to report failure, or print no notice at all? | Return an outcome from `main` and print only on success. |

---

## Decision

- `syncFrom`: removed from all seven entries in `library.json`. Nothing outside this repo is edited.
- Counted uses: only runs the user starts, including a single-click URL open. Boot sequences, Mobile Remote Control adb commands and automatic runs do not count.
- Library script working directory: fixed first under its own bug report ([scripts_library_cwd_is_extension_folder.md](scripts_library_cwd_is_extension_folder.md), archived beside this file); the notice is built on top.
- device-connect: `debug_connect.connect.main` reports its outcome, and the notice prints only on real success.
- Other open points: the recommended answers apply.

---

## Implementation Notes

Per `CLAUDE.md`, agents do not run `npm test` or the full suite in this repo; the owner does. `tsc --noEmit` passes. No test file was run.

- Working-directory bug fixed first: [scripts_library_cwd_is_extension_folder.md](scripts_library_cwd_is_extension_folder.md). `runLibraryScript` passes the first workspace folder as the `workspaceRoot` run token.
- Use counting: `extension/src/exec/runUse.ts` holds the listener (`setUseListener` / `recordUse`, installed in `extension.ts`) and `RUN_PIN_AUTO_COMMAND` (`saropaWorkspace.runPinAuto`, registered in `shortcutCommands.ts`, not contributed). Chain/trigger, run on save, watch link, branch set, overnight and boot sequence launch through it.
- Flag threading: `runShortcutCommand(store, shortcut, { force, countUse })` (counts by default), `runShortcut(..., { extraTokens, countUse })`, `runAction(shortcut, source, countUse)`, `runShellAction(..., { lockName, countUse })`, a trailing `countUse` on `runInBackground`. Everything below `runShortcutCommand` defaults to not counting.
- Outcomes reported: `runInExternal` returns a boolean, `runVsCommand` returns `{ ok, result }`, `runMacro` returns whether every step succeeded, `runRoutine` returns true when members ran and none failed, `openUrl` returns `openExternal`'s result.
- Prompt: pure logic and migration in `activation/ratePrompt.ts`, toast and in-flight guard in `activation/activationOffers.ts` (shared `getOutputChannel()`). Keys `ratePrompt.message`, `ratePrompt.rateMarketplace`, `ratePrompt.rateOpenVsx`, `ratePrompt.notNow`, `ratePrompt.never`; the old `rate`, `remindLater`, `noThanks` keys are removed.
- Scripts: `_shared/saropa_rate_notice.py`; project file passed in `SAROPA_WORKSPACE_PROJECT_FILE` (configured location, else an existing legacy one). The helper also skips the notice for `-h` / `--help` / `--dry-run` in the arguments, which covers run-test forwarding `--help` to `flutter test` and the two scripts that read no arguments. Fallbacks print nothing; the argparse scripts' fallback still registers `--no-rate-prompt` (hidden) and run-test's fallback still strips it, so a script copied out without `_shared` accepts the flag.
- device-connect: every `debug_connect.connect` handler and `main` return a success boolean; option 4 (status) counts as success. The exit code is unchanged (0 for a failed menu action).
- dependency-report: the success point is a written report.
- Found, not fixed: `flutter-sdk-repair` changes directory to `Path(__file__).parent.parent` (`<extension>/scripts`), not the project, so its restore and verify steps do not run in the user's project. Filed as [flutter_sdk_repair_project_dir_is_extension_folder.md](flutter_sdk_repair_project_dir_is_extension_folder.md).

---

## Commits

---

## Finish Report (2026-11-30)

**Outcome:** implemented and reviewed; partially verified. Open verification moved to [PLAN_rate_prompt_verification.md](../../../PLAN_rate_prompt_verification.md).

**Review findings fixed in this round**

- A routine whose `command` member threw, or whose `macro` member had a failed step, read as "dispatched", reported a clean run and counted as a successful use. `runAction` now notes those failures (`noteActionFailure` in `exec/routineRunner.ts`) and the routine scores the member as failed. Kept out of `runStatusRegistry`, so standalone command runs gain no tree badge and the run-analytics split is unchanged. New l10n key `routine.note.actionFailed`.
- A script copied out without `_shared` rejected `--no-rate-prompt` (argparse error) or forwarded it to `flutter test`. The import fallbacks in organize-output, dart-process-clean, dependency-report and device-connect now register the flag (hidden from help), and run-test's fallback strips it.
- The project file named by `SAROPA_WORKSPACE_PROJECT_FILE` is read only when it is a regular file of at most 5 MB, so a FIFO or device path cannot block a script at its success point.

**Hardening and documented constraints**

- Two windows: each has its own in-flight guard over shared `globalState`; two uses finishing at the same moment can count once, and both windows can show a toast. Dismissal is read first on every call, so a dismissal in either window stops both. Documented at `countUseAndPrompt`.
- device-connect outcome: option 4 (status) counts as a success even when no device is connected (it only reports); Express + logging normally ends with Ctrl+C (exit 130), so it rarely prints the notice; `run_post_connect_suite` failures (scrcpy, logcat) do not change the outcome.
- flutter-sdk-repair working directory: not fixed (the fix would delete the user's `pubspec.lock`); filed as a bug.

**Tests added in this round:** `chainRunner.test.ts` (chain follower, system-event and idle triggers launch through `saropaWorkspace.runPinAuto`), `runUseCounting.test.ts` (routine with a failed command member does not count; a source scan pins the four `runPin` launch sites and the five `runPinAuto` ones, which covers the overnight run), `routineRunner.test.ts` (a noted action failure fails the member; an older note does not).

**Verification**

- Tests were audited by inspection only (imports, stubs, timing, waits on results); no test was run, per repo policy.
- `tsc --noEmit` ran once and stopped on a syntax error in a new test line, which was then fixed; the edited files were syntax-checked with esbuild. Type checking after that fix is unverified.
- Python: every edited script and the helper compile; the helper was run in isolation for every suppression case; the argparse fallbacks were checked with the shared module made unimportable (flag accepted, parsing stops before any action). No script's real action was run.
- No Extension Development Host or installed-extension check.
