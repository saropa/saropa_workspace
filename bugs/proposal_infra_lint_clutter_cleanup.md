# Lint clutter: unused code and style nitpicks in the extension

**Status: Open**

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

- [ ] `src/activation/activationHelpers.ts:14` `gatedNotice`
- [ ] `src/board/needsEdit.ts:2` `MAX_LINE`
- [ ] `src/board/ruleAssign.ts:2` `Parsed`
- [ ] `src/board/ruleAssign.ts:2` `indentOf`
- [ ] `src/board/ruleAssign.ts:2` `losesData`
- [ ] `src/board/tagsEditorHtml.ts:42` `meta`
- [ ] `src/commands/bootSequence.ts:38` `emptyData`
- [ ] `src/commands/branchSetCommands.ts:2` `Shortcut`
- [ ] `src/commands/dailyReport.ts:6` `telemetry`
- [ ] `src/commands/editConfig.ts:3` `LEGACY_PROJECT_FILE_RELATIVE`
- [ ] `src/commands/shortcutConfigCommands.ts:185` `store`
- [ ] `src/exec/actionReport.ts:5` `path`
- [ ] `src/exec/actionRunner.ts:2` `path`
- [ ] `src/exec/actionRunner.ts:18` `fenceBlock`
- [ ] `src/exec/actionRunner.ts:18` `summarizeReportBody`
- [ ] `src/exec/actionRunner.ts:20` `reportRelativePath`
- [ ] `src/exec/actionTokens.ts:5` `path`
- [ ] `src/exec/folderWatchEngine.ts:21` `repoIssuesUrl`
- [ ] `src/exec/projectStats.ts:11` `summarizeLanguages`
- [ ] `src/exec/projectStats.ts:12` `parseStatsMarker`
- [ ] `src/exec/projectStats.ts:14` `statsHeadline`
- [ ] `src/exec/projectStats.ts:17` `StatsMarker`
- [ ] `src/exec/routineText.ts:3` `path`
- [ ] `src/extension.ts:10` `createRoutineHooks`
- [ ] `src/extension.ts:10` `registerShortcutCommands`
- [ ] `src/extension.ts:11` `registerSetCommands`
- [ ] `src/extension.ts:12` `registerBranchSetCommands`
- [ ] `src/extension.ts:13` `registerSimulationPreview`
- [ ] `src/extension.ts:14` `registerRunAnalytics`
- [ ] `src/extension.ts:17` `registerRunOutputDiff`
- [ ] `src/extension.ts:18` `setRoutineHooks`
- [ ] `src/extension.ts:20` `ChainRunner`
- [ ] `src/extension.ts:21` `GitEventWatcher`
- [ ] `src/extension.ts:23` `BranchSetBinder`
- [ ] `src/extension.ts:24` `IdleMonitor`
- [ ] `src/extension.ts:26` `Heartbeat`
- [ ] `src/extension.ts:27` `registerProcessMonitorCommands`
- [ ] `src/extension.ts:28` `PlannerPanel`
- [ ] `src/extension.ts:29` `registerHygieneCommands`
- [ ] `src/extension.ts:30` `registerBloatCommands`
- [ ] `src/extension.ts:31` `registerProjectStatsCommand`
- [ ] `src/extension.ts:32` `processRegistry`
- [ ] `src/extension.ts:33` `metricBadges`
- [ ] `src/extension.ts:43` `registerRecipeCommands`
- [ ] `src/model/folderWatch.ts:2` `path`
- [ ] `src/model/shortcutStore.ts:4` `ShortcutExecConfig`
- [ ] `src/model/shortcutStore.ts:6` `ShortcutMetric`
- [ ] `src/model/shortcutStore.ts:7` `ShortcutSchedule`
- [ ] `src/model/shortcutStore.ts:9` `ShortcutSet`
- [ ] `src/model/shortcutStore.ts:10` `ShortcutTrigger`
- [ ] `src/model/shortcutStore.ts:11` `SystemEventName`
- [ ] `src/model/shortcutStore.ts:12` `ProjectShortcutsFile`
- [ ] `src/model/shortcutStore.ts:13` `PROJECT_SHORTCUTS_VERSION`
- [ ] `src/model/shortcutStore.ts:14` `PROJECT_FILE_RELATIVE`
- [ ] `src/model/shortcutStore.ts:15` `DEFAULT_SET_NAME`
- [ ] `src/model/shortcutStore.ts:16` `emptyProjectShortcutsFile`
- [ ] `src/model/shortcutStore.ts:17` `shortcutKind`
- [ ] `src/model/shortcutStore.ts:19` `globalStoredPath`
- [ ] `src/model/shortcutStore.ts:19` `parseGlobalPath`
- [ ] `src/model/shortcutStore.ts:20` `RecipeCategory`
- [ ] `src/model/shortcutStore.ts:20` `RecipeResult`
- [ ] `src/model/shortcutStore.ts:20` `detectOnDemandRecipes`
- [ ] `src/model/shortcutStore.ts:21` `detectScheduledRecipes`
- [ ] `src/model/shortcutStore.ts:22` `detectSuiteRecipes`
- [ ] `src/model/shortcutStore.ts:23` `detectProcessRecipes`
- [ ] `src/model/shortcutStore.ts:24` `detectHygieneRecipes`
- [ ] `src/model/shortcutStore.ts:25` `detectRoutineRecipes`
- [ ] `src/model/shortcutStore.ts:26` `detectAiContextRecipes`
- [ ] `src/model/shortcutStore.ts:27` `getOutputChannel`
- [ ] `src/model/shortcutStore.ts:28` `SharedShortcut`
- [ ] `src/model/shortcutStore.ts:29` `l10n`
- [ ] `src/model/shortcutStore.ts:32` `GLOBAL_STATE_KEY`
- [ ] `src/model/shortcutStore.ts:33` `GLOBAL_GROUPS_KEY`
- [ ] `src/model/shortcutStore.ts:34` `RECIPE_GROUPS`
- [ ] `src/model/shortcutStore.ts:35` `RECIPE_SUBGROUPS`
- [ ] `src/model/shortcutStore.ts:37` `recipeGroupId`
- [ ] `src/model/shortcutStore.ts:38` `recipeSubGroupId`
- [ ] `src/model/shortcutStore.ts:40` `recipeGroupColor`
- [ ] `src/model/shortcutStore.ts:44` `isGlobPattern`
- [ ] `src/model/shortcutStore.ts:45` `setsEqual`
- [ ] `src/model/shortcutStore.ts:46` `sameSetName`
- [ ] `src/model/shortcutStoreSets.ts:4` `ShortcutExecConfig`
- [ ] `src/model/shortcutStoreSets.ts:6` `ShortcutMetric`
- [ ] `src/model/shortcutStoreSets.ts:7` `ShortcutSchedule`
- [ ] `src/model/shortcutStoreSets.ts:8` `ShortcutScope`
- [ ] `src/model/shortcutStoreSets.ts:10` `ShortcutTrigger`
- [ ] `src/model/shortcutStoreSets.ts:11` `SystemEventName`
- [ ] `src/model/shortcutStoreSets.ts:13` `PROJECT_SHORTCUTS_VERSION`
- [ ] `src/model/shortcutStoreSets.ts:14` `PROJECT_FILE_RELATIVE`
- [ ] `src/model/shortcutStoreSets.ts:16` `emptyProjectShortcutsFile`
- [ ] `src/model/shortcutStoreSets.ts:17` `shortcutKind`
- [ ] `src/model/shortcutStoreSets.ts:19` `globalStoredPath`
- [ ] `src/model/shortcutStoreSets.ts:19` `parseGlobalPath`
- [ ] `src/model/shortcutStoreSets.ts:20` `RecipeCategory`
- [ ] `src/model/shortcutStoreSets.ts:20` `RecipeResult`
- [ ] `src/model/shortcutStoreSets.ts:20` `detectOnDemandRecipes`
- [ ] `src/model/shortcutStoreSets.ts:21` `detectScheduledRecipes`
- [ ] `src/model/shortcutStoreSets.ts:22` `detectSuiteRecipes`
- [ ] `src/model/shortcutStoreSets.ts:23` `detectProcessRecipes`
- [ ] `src/model/shortcutStoreSets.ts:24` `detectHygieneRecipes`
- [ ] `src/model/shortcutStoreSets.ts:25` `detectRoutineRecipes`
- [ ] `src/model/shortcutStoreSets.ts:26` `detectAiContextRecipes`
- [ ] `src/model/shortcutStoreSets.ts:27` `getOutputChannel`
- [ ] `src/model/shortcutStoreSets.ts:28` `SharedShortcut`
- [ ] `src/model/shortcutStoreSets.ts:29` `l10n`
- [ ] `src/model/shortcutStoreSets.ts:31` `MoveTarget`
- [ ] `src/model/shortcutStoreSets.ts:32` `GLOBAL_STATE_KEY`
- [ ] `src/model/shortcutStoreSets.ts:33` `GLOBAL_GROUPS_KEY`
- [ ] `src/model/shortcutStoreSets.ts:34` `RECIPE_GROUPS`
- [ ] `src/model/shortcutStoreSets.ts:35` `RECIPE_SUBGROUPS`
- [ ] `src/model/shortcutStoreSets.ts:36` `RECIPE_GROUP_EXPANDED_PREFIX`
- [ ] `src/model/shortcutStoreSets.ts:37` `recipeGroupId`
- [ ] `src/model/shortcutStoreSets.ts:38` `recipeSubGroupId`
- [ ] `src/model/shortcutStoreSets.ts:39` `isSyntheticRecipeGroupId`
- [ ] `src/model/shortcutStoreSets.ts:40` `recipeGroupColor`
- [ ] `src/model/shortcutStoreSets.ts:41` `isGlobPattern`
- [ ] `src/model/shortcutStoreSets.ts:42` `setsEqual`
- [ ] `src/test/_stub/fakeDom.ts:16` `FakeDataTransfer`
- [ ] `src/test/_stub/vscode.ts:17` `Disposable`
- [ ] `src/test/board/boardHtmlBoxes.test.ts:211` `html`
- [ ] `src/test/board/sinceLast.test.ts:205` `b`
- [ ] `src/test/board/sinceLast.test.ts:206` `c`
- [ ] `src/test/bootSequence.test.ts:39` `ExtensionContext`
- [ ] `src/test/folderWatchRowCommands.test.ts:8` `Uri`
- [ ] `src/test/launcherScriptFolded.test.ts:6` `head`
- [ ] `src/test/launcherScriptSplit.test.ts:6` `button`
- [ ] `src/test/processMonitorCommands.test.ts:12` `fakeContext`
- [ ] `src/test/shortcutStoreMutation.test.ts:56` `addShortcut`
- [ ] `src/test/standupDigest.test.ts:13` `StandupDigest`
- [ ] `src/test/wiringViews.test.ts:23` `flushEvents`
- [ ] `src/views/launcherViewData.ts:2` `path`
- [ ] `src/views/launcherViewData.ts:12` `ProjectFilesTreeProvider`
- [ ] `src/views/remoteControl/remoteControlWire.ts:5` `groupAdbCatalog`
- [ ] `src/views/scriptsTreeProvider.ts:6` `l10n`
- [ ] `src/views/setParamsScript.ts:3` `vscode`
- [ ] `src/views/shortcutRowDescription.ts:142` `lastRun`
- [ ] `src/views/shortcutRowDescription.ts:143` `lockedBy`
- [ ] `src/views/tagsEditorPanel.ts:10` `SeverityDict`

## 2. Style nitpicks (10)

### no-useless-escape (2)

- [ ] `src/model/androidProfileParse.ts:229`
- [ ] `src/test/board/boardHtmlHeader.test.ts:131`

### no-control-regex (8)

- [ ] `src/board/futureBlock.ts:229`
- [ ] `src/board/groupEdit.ts:17`
- [ ] `src/board/health.ts:124`
- [ ] `src/board/patch.ts:153`
- [ ] `src/board/reportParsers.ts:13`
- [ ] `src/board/reportSummary.ts:147`
- [ ] `src/commands/noteMarkdown.ts:29`
- [ ] `src/commands/noteMarkdown.ts:44`
