# Plan: verify the use-based rating prompt and the script notice

**Status: Open**

Created: 2026-11-30
Source: [proposal_ux_rate_prompt_alignment.md](history/2026.11/2026.11.30/proposal_ux_rate_prompt_alignment.md) (implemented; its finish report lists what was checked)

The rating prompt now counts successful runs the user starts, and the seven bundled library scripts print a rating notice on STDERR after success. The code is written and the test files were audited by inspection only. Nothing below has been run.

## Open items

- [ ] Run the full suite (owner only, per repo policy) and fix any failure in: `ratePrompt.test.ts`, `ratePromptFlow.test.ts`, `runUseCounting.test.ts`, `chainRunner.test.ts`, `routineRunner.test.ts`, `extension.test.ts`, `scriptRunner.test.ts`, `shortcutStore.test.ts`, `shortcutProjectFile.test.ts`, `activationHelpers.test.ts`, `bootSequence.test.ts`, `branchSets.test.ts`, `wiringCommands.test.ts`, `wiringWatchers.test.ts`.
- [ ] `tsc --noEmit` clean after the last test edits (the one allowed run stopped on a test syntax error that was then fixed; the fix was syntax-checked with esbuild only).
- [ ] Extension Development Host: the toast after the 2nd successful run, light and dark theme, both inline links rendered as links; "View the store page" opens the plain listing, "Report an issue" opens the GitHub issues page. Screenshot.
- [ ] Extension Development Host: `Not now` and closing the toast bring it back on the 10th following successful run; either rate button or `Don’t ask again` stops it for good, including after a reload.
- [ ] Installed (packaged `.vsix`) extension, not the development host: a library script runs with cwd = the open project folder.
- [ ] Each of the seven scripts, run for real in a sample project: the notice appears on STDERR after success only, and STDOUT is byte-identical with and without `--no-rate-prompt` (redirect STDOUT to two files and compare).
- [ ] `--no-rate-prompt` and `"rate_prompt": false` suppress the notice in a real run of at least one argparse script (organize-output), one forwarding script (run-test) and one no-argument script (daily-report).
- [ ] device-connect: confirm the notice for a real Express connect, and its absence when adb is missing or no device resolves.
- [ ] flutter-sdk-repair, run for real in a Flutter project: STEP 4 backs up `pubspec.lock` and restores that project, STEP 5 runs there, and in a folder without `pubspec.yaml` it exits before STEP 1. Fix: [flutter_sdk_repair_project_dir_is_extension_folder.md](history/2026.11/2026.11.30/flutter_sdk_repair_project_dir_is_extension_folder.md).
