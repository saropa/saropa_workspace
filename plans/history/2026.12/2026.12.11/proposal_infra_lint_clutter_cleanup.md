# Lint clutter: unused code and style nitpicks in the extension

**Status: Done (2026-12-11)**

## What was done

- All 138 unused names removed. Re-export lines (`export { ... } from`) were kept, so existing import paths still work.
- Both unneeded escapes removed.
- The 8 `no-control-regex` findings are intentional (they match control characters to strip or reject them), so each got a one-line disable comment with the reason. The patterns are unchanged.
- `npm run lint` afterward: none of the listed findings remain; 30 findings from rules outside this list (25 errors, 5 warnings) are still reported. `tsc --noEmit` passes. Tests were not run.

Severity: Low (cleanup)

Lint output as reported by the tool. None of these is a confirmed defect.

Lint command:

```bash
cd D:/src/saropa_workspace/extension
npm run lint
```

Paths are relative to `extension/`.

## 1. Unused variables and imports (138)

Remove them in code. Greying them out in the editor is not enough.

- [x] `src/activation/activationHelpers.ts:14` `gatedNotice`
- [x] `src/board/needsEdit.ts:2` `MAX_LINE`
- [x] `src/board/ruleAssign.ts:2` `Parsed`
- [x] `src/board/ruleAssign.ts:2` `indentOf`
- [x] `src/board/ruleAssign.ts:2` `losesData`
- [x] `src/board/tagsEditorHtml.ts:42` `meta`
- [x] `src/commands/bootSequence.ts:38` `emptyData`
- [x] `src/commands/branchSetCommands.ts:2` `Shortcut`
- [x] `src/commands/dailyReport.ts:6` `telemetry`
- [x] `src/commands/editConfig.ts:3` `LEGACY_PROJECT_FILE_RELATIVE`
- [x] `src/commands/shortcutConfigCommands.ts:185` `store`
- [x] `src/exec/actionReport.ts:5` `path`
- [x] `src/exec/actionRunner.ts:2` `path`
- [x] `src/exec/actionRunner.ts:18` `fenceBlock`
- [x] `src/exec/actionRunner.ts:18` `summarizeReportBody`
- [x] `src/exec/actionRunner.ts:20` `reportRelativePath`
- [x] `src/exec/actionTokens.ts:5` `path`
- [x] `src/exec/folderWatchEngine.ts:21` `repoIssuesUrl`
- [x] `src/exec/projectStats.ts:11` `summarizeLanguages`
- [x] `src/exec/projectStats.ts:12` `parseStatsMarker`
- [x] `src/exec/projectStats.ts:14` `statsHeadline`
- [x] `src/exec/projectStats.ts:17` `StatsMarker`
- [x] `src/exec/routineText.ts:3` `path`
- [x] `src/extension.ts:10` `createRoutineHooks`
- [x] `src/extension.ts:10` `registerShortcutCommands`
- [x] `src/extension.ts:11` `registerSetCommands`
- [x] `src/extension.ts:12` `registerBranchSetCommands`
- [x] `src/extension.ts:13` `registerSimulationPreview`
- [x] `src/extension.ts:14` `registerRunAnalytics`
- [x] `src/extension.ts:17` `registerRunOutputDiff`
- [x] `src/extension.ts:18` `setRoutineHooks`
- [x] `src/extension.ts:20` `ChainRunner`
- [x] `src/extension.ts:21` `GitEventWatcher`
- [x] `src/extension.ts:23` `BranchSetBinder`
- [x] `src/extension.ts:24` `IdleMonitor`
- [x] `src/extension.ts:26` `Heartbeat`
- [x] `src/extension.ts:27` `registerProcessMonitorCommands`
- [x] `src/extension.ts:28` `PlannerPanel`
- [x] `src/extension.ts:29` `registerHygieneCommands`
- [x] `src/extension.ts:30` `registerBloatCommands`
- [x] `src/extension.ts:31` `registerProjectStatsCommand`
- [x] `src/extension.ts:32` `processRegistry`
- [x] `src/extension.ts:33` `metricBadges`
- [x] `src/extension.ts:43` `registerRecipeCommands`
- [x] `src/model/folderWatch.ts:2` `path`
- [x] `src/model/shortcutStore.ts:4` `ShortcutExecConfig`
- [x] `src/model/shortcutStore.ts:6` `ShortcutMetric`
- [x] `src/model/shortcutStore.ts:7` `ShortcutSchedule`
- [x] `src/model/shortcutStore.ts:9` `ShortcutSet`
- [x] `src/model/shortcutStore.ts:10` `ShortcutTrigger`
- [x] `src/model/shortcutStore.ts:11` `SystemEventName`
- [x] `src/model/shortcutStore.ts:12` `ProjectShortcutsFile`
- [x] `src/model/shortcutStore.ts:13` `PROJECT_SHORTCUTS_VERSION`
- [x] `src/model/shortcutStore.ts:14` `PROJECT_FILE_RELATIVE`
- [x] `src/model/shortcutStore.ts:15` `DEFAULT_SET_NAME`
- [x] `src/model/shortcutStore.ts:16` `emptyProjectShortcutsFile`
- [x] `src/model/shortcutStore.ts:17` `shortcutKind`
- [x] `src/model/shortcutStore.ts:19` `globalStoredPath`
- [x] `src/model/shortcutStore.ts:19` `parseGlobalPath`
- [x] `src/model/shortcutStore.ts:20` `RecipeCategory`
- [x] `src/model/shortcutStore.ts:20` `RecipeResult`
- [x] `src/model/shortcutStore.ts:20` `detectOnDemandRecipes`
- [x] `src/model/shortcutStore.ts:21` `detectScheduledRecipes`
- [x] `src/model/shortcutStore.ts:22` `detectSuiteRecipes`
- [x] `src/model/shortcutStore.ts:23` `detectProcessRecipes`
- [x] `src/model/shortcutStore.ts:24` `detectHygieneRecipes`
- [x] `src/model/shortcutStore.ts:25` `detectRoutineRecipes`
- [x] `src/model/shortcutStore.ts:26` `detectAiContextRecipes`
- [x] `src/model/shortcutStore.ts:27` `getOutputChannel`
- [x] `src/model/shortcutStore.ts:28` `SharedShortcut`
- [x] `src/model/shortcutStore.ts:29` `l10n`
- [x] `src/model/shortcutStore.ts:32` `GLOBAL_STATE_KEY`
- [x] `src/model/shortcutStore.ts:33` `GLOBAL_GROUPS_KEY`
- [x] `src/model/shortcutStore.ts:34` `RECIPE_GROUPS`
- [x] `src/model/shortcutStore.ts:35` `RECIPE_SUBGROUPS`
- [x] `src/model/shortcutStore.ts:37` `recipeGroupId`
- [x] `src/model/shortcutStore.ts:38` `recipeSubGroupId`
- [x] `src/model/shortcutStore.ts:40` `recipeGroupColor`
- [x] `src/model/shortcutStore.ts:44` `isGlobPattern`
- [x] `src/model/shortcutStore.ts:45` `setsEqual`
- [x] `src/model/shortcutStore.ts:46` `sameSetName`
- [x] `src/model/shortcutStoreSets.ts:4` `ShortcutExecConfig`
- [x] `src/model/shortcutStoreSets.ts:6` `ShortcutMetric`
- [x] `src/model/shortcutStoreSets.ts:7` `ShortcutSchedule`
- [x] `src/model/shortcutStoreSets.ts:8` `ShortcutScope`
- [x] `src/model/shortcutStoreSets.ts:10` `ShortcutTrigger`
- [x] `src/model/shortcutStoreSets.ts:11` `SystemEventName`
- [x] `src/model/shortcutStoreSets.ts:13` `PROJECT_SHORTCUTS_VERSION`
- [x] `src/model/shortcutStoreSets.ts:14` `PROJECT_FILE_RELATIVE`
- [x] `src/model/shortcutStoreSets.ts:16` `emptyProjectShortcutsFile`
- [x] `src/model/shortcutStoreSets.ts:17` `shortcutKind`
- [x] `src/model/shortcutStoreSets.ts:19` `globalStoredPath`
- [x] `src/model/shortcutStoreSets.ts:19` `parseGlobalPath`
- [x] `src/model/shortcutStoreSets.ts:20` `RecipeCategory`
- [x] `src/model/shortcutStoreSets.ts:20` `RecipeResult`
- [x] `src/model/shortcutStoreSets.ts:20` `detectOnDemandRecipes`
- [x] `src/model/shortcutStoreSets.ts:21` `detectScheduledRecipes`
- [x] `src/model/shortcutStoreSets.ts:22` `detectSuiteRecipes`
- [x] `src/model/shortcutStoreSets.ts:23` `detectProcessRecipes`
- [x] `src/model/shortcutStoreSets.ts:24` `detectHygieneRecipes`
- [x] `src/model/shortcutStoreSets.ts:25` `detectRoutineRecipes`
- [x] `src/model/shortcutStoreSets.ts:26` `detectAiContextRecipes`
- [x] `src/model/shortcutStoreSets.ts:27` `getOutputChannel`
- [x] `src/model/shortcutStoreSets.ts:28` `SharedShortcut`
- [x] `src/model/shortcutStoreSets.ts:29` `l10n`
- [x] `src/model/shortcutStoreSets.ts:31` `MoveTarget`
- [x] `src/model/shortcutStoreSets.ts:32` `GLOBAL_STATE_KEY`
- [x] `src/model/shortcutStoreSets.ts:33` `GLOBAL_GROUPS_KEY`
- [x] `src/model/shortcutStoreSets.ts:34` `RECIPE_GROUPS`
- [x] `src/model/shortcutStoreSets.ts:35` `RECIPE_SUBGROUPS`
- [x] `src/model/shortcutStoreSets.ts:36` `RECIPE_GROUP_EXPANDED_PREFIX`
- [x] `src/model/shortcutStoreSets.ts:37` `recipeGroupId`
- [x] `src/model/shortcutStoreSets.ts:38` `recipeSubGroupId`
- [x] `src/model/shortcutStoreSets.ts:39` `isSyntheticRecipeGroupId`
- [x] `src/model/shortcutStoreSets.ts:40` `recipeGroupColor`
- [x] `src/model/shortcutStoreSets.ts:41` `isGlobPattern`
- [x] `src/model/shortcutStoreSets.ts:42` `setsEqual`
- [x] `src/test/_stub/fakeDom.ts:16` `FakeDataTransfer`
- [x] `src/test/_stub/vscode.ts:17` `Disposable`
- [x] `src/test/board/boardHtmlBoxes.test.ts:211` `html`
- [x] `src/test/board/sinceLast.test.ts:205` `b`
- [x] `src/test/board/sinceLast.test.ts:206` `c`
- [x] `src/test/bootSequence.test.ts:39` `ExtensionContext`
- [x] `src/test/folderWatchRowCommands.test.ts:8` `Uri`
- [x] `src/test/launcherScriptFolded.test.ts:6` `head`
- [x] `src/test/launcherScriptSplit.test.ts:6` `button`
- [x] `src/test/processMonitorCommands.test.ts:12` `fakeContext`
- [x] `src/test/shortcutStoreMutation.test.ts:56` `addShortcut`
- [x] `src/test/standupDigest.test.ts:13` `StandupDigest`
- [x] `src/test/wiringViews.test.ts:23` `flushEvents`
- [x] `src/views/launcherViewData.ts:2` `path`
- [x] `src/views/launcherViewData.ts:12` `ProjectFilesTreeProvider`
- [x] `src/views/remoteControl/remoteControlWire.ts:5` `groupAdbCatalog`
- [x] `src/views/scriptsTreeProvider.ts:6` `l10n`
- [x] `src/views/setParamsScript.ts:3` `vscode`
- [x] `src/views/shortcutRowDescription.ts:142` `lastRun`
- [x] `src/views/shortcutRowDescription.ts:143` `lockedBy`
- [x] `src/views/tagsEditorPanel.ts:10` `SeverityDict`

## 2. Style nitpicks (10)

### no-useless-escape (2)

- [x] `src/model/androidProfileParse.ts:229`
- [x] `src/test/board/boardHtmlHeader.test.ts:131`

### no-control-regex (8)

- [x] `src/board/futureBlock.ts:229`
- [x] `src/board/groupEdit.ts:17`
- [x] `src/board/health.ts:124`
- [x] `src/board/patch.ts:153`
- [x] `src/board/reportParsers.ts:13`
- [x] `src/board/reportSummary.ts:147`
- [x] `src/commands/noteMarkdown.ts:29`
- [x] `src/commands/noteMarkdown.ts:44`
