# Plan: verify the one-time rating prompt and the script folder fixes

**Status: Open**

Created: 2026-11-30
Source: [proposal_ux_rate_prompt_alignment.md](history/2026.11/2026.11.30/proposal_ux_rate_prompt_alignment.md) (superseded by the simpler one-time prompt)

The rating prompt is one information message shown once, at the first activation after install or update, with Rate on Marketplace and Rate on Open VSX. Use counting and the bundled scripts' rating notice were removed. Nothing below has been run.

## Open items

- [ ] Run the full suite (owner only, per repo policy) and fix any failure in: `ratePrompt.test.ts`, `routineRunner.test.ts`, `scriptRunner.test.ts`, `extension.test.ts`.
- [ ] Extension Development Host, fresh profile: the toast appears once at activation with the exact text and both buttons, light and dark theme; each button opens that store's review page. Screenshot.
- [ ] Extension Development Host: after the toast was shown (answered or closed), a reload does not show it again; a profile with `saropaWorkspace.ratePrompt.dismissed` set to true never shows it.
- [ ] Installed (packaged `.vsix`) extension: the message names "Saropa Workspace" (the manifest's `%extension.displayName%` resolved), not the placeholder.
- [ ] Installed (packaged `.vsix`) extension, not the development host: a library script runs with cwd = the open project folder.
- [ ] flutter-sdk-repair, run for real in a Flutter project: STEP 4 backs up `pubspec.lock` and restores that project, STEP 5 runs there, and in a folder without `pubspec.yaml` it exits before STEP 1. Fix: [flutter_sdk_repair_project_dir_is_extension_folder.md](history/2026.11/2026.11.30/flutter_sdk_repair_project_dir_is_extension_folder.md).
