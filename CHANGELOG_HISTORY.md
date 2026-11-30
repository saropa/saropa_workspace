# Changelog Archive

This archive is for older versions. For current changes see [CHANGELOG.md](https://saropa.com/developers/saropa-workspace/changelog/).

---

## [1.9.1]

You can now watch a GitHub repo the same way you watch a folder — get a toast when a new issue or pull request opens, right from the Watches view. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-9-1)

### Added

- Watches can now target a GitHub repository, not just a folder or file. `Watch GitHub Repo for New Issues/PRs...` (from the Watches view toolbar or the command palette) links an `owner/repo`, signs you in to GitHub on first use if needed, and polls it on an interval (`saropaWorkspace.github.pollIntervalMinutes`, default 5) for newly-opened issues and pull requests. A repo watch shows up as a row in the same Watches view as folder watches — same unseen-count badge, same enable/disable/global/remove actions, same "click to open and clear the count" gesture, just pointed at a repo's GitHub page instead of a file. Draft PRs are included; edits/comments on an existing issue do not re-alert, only newly-opened items do.
- Adding a repo watch now offers optional label and author filters — leave both blank to alert on every open issue/PR (unchanged), or narrow to items carrying one of a set of labels and/or opened by a specific GitHub user.
- The "Watch GitHub Repo" prompt now prefills `owner/repo` from the active project's `origin` git remote when it points at GitHub, so watching the project you already have open is a single confirm.
- Manage Watches now offers a "Change repository" action on repo watches, so you can retarget an existing watch's `owner/repo` without losing its label, alert scope, or filters (which a remove-and-re-add would).
- A repo watch poll now logs a one-line warning to the "Saropa Workspace" output channel when GitHub's rate limit is close to running out (10 or fewer requests remaining), so several watched repos on a short poll interval give you a heads-up before fetches start silently failing instead of after.

### Changed

- The Launcher ("Quick Open") watch cards now render repo watches with the correct github glyph, kind text, and full `owner/repo` label instead of folder-watch defaults.

### Fixed

- Manage Watches: a disabled or global repo watch now shows the correct icon (eye-closed / globe) instead of always showing the github glyph regardless of state.
- Adding a repo watch with different casing (`Facebook/react` vs `facebook/REACT`) no longer creates a duplicate — GitHub slugs are case-insensitive.
- Pasting a slug with trailing whitespace into the "Watch GitHub Repo" input no longer triggers a false "invalid" validation error.
- Removing, disabling, or scoping out a repo watch now actually cleans up its cached items from memory — an earlier pass wired the cleanup into the same path folder watches use, but a repo watch never travels that path (it has no live `FileSystemWatcher` to disarm), so the cleanup silently never ran for any repo watch.
- The `/issues` and `/pulls` GitHub API calls now run in parallel instead of sequentially, halving per-repo scan latency.
- A repo watch's `owner/repo` target no longer runs through the folder-containment check meant for filesystem paths — it could accidentally alert (or fail to alert) in a project whose folder name happened to collide with the slug.
- A GitHub sign-in failure that isn't a plain decline (no auth provider registered, a network error mid-handshake) is now logged to the "Saropa Workspace" output channel instead of silently falling through to an unauthenticated fetch, which made a private repo's "never shows anything" behavior undiagnosable.
- A repo-watch poll that throws outside the per-watch scan (rather than being caught and logged there already) is now caught and logged too, so a single unexpected failure can no longer silently stop the polling timer from rescheduling itself.
- The toast's "Open" action and a repo-watch row's click-to-open now open the actual newest issue/PR — they previously picked by array position on a lexicographically-sorted composite key ("issue:9" sorted after "issue:80" as strings), which could open an older item instead of the newest one.
- A repo watch added with no project folder open (e.g. from the Command Palette in an empty window) no longer alerts nowhere forever — it now defaults to global so it has a home, since a repo slug (unlike a folder watch) has no "containing project" to fall back to.
- All repo watches now poll concurrently instead of one at a time, so N watched repos cost one poll tick's latency instead of N.
- The case-insensitive duplicate-slug check for repo watches (`Facebook/react` vs `facebook/REACT`) is now also enforced at the storage layer, not just in the "Watch GitHub Repo" command — a future add path that stores a watch directly can no longer bypass it.
- Adding two repo watches back to back (or a fast enable/disable toggle) could fire a duplicate pair of concurrent seed fetches for the same still-unseeded repo watch; now guarded.

### Internal
- `FolderWatch` gained an optional `kind` field (`"folder"` | `"repo"`); absent `kind` reads as `"folder"`, so every existing watch keeps behaving exactly as it did.

---

## [1.9.0]

Publish-script hardening and automation — the release tool now recovers from a diverged `origin/main` on its own, runs unattended for agents and CI, and can report its results as machine-readable JSON. Nothing user-visible in the extension itself changed. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-9-0)

### Internal

- The publish script now validates `--json-file` paths at startup — a missing parent directory is caught before the run begins rather than failing silently at the end after all steps have completed.
- The publish script now supports `--json-schema` to emit the JSON result schema and exit, so agents can validate their parsing logic without running a real publish.
- Added subprocess-level tests for `--json-file` and `--json-schema`.
- The publish script's stash/rebase/pop sequence now sleeps for a configurable number of seconds (default 3, `--rebase-debounce`) between the rebase completing and the stash pop, giving VS Code's file watcher time to settle before the working tree returns to its final state. Previously the intermediate rebase states caused false-positive churn in the file explorer (e.g. archived bug files briefly appearing as new). A rebase or stash-pop failure now leaves the working tree untouched and prints the exact recovery command (`git rebase --continue`/`--abort`, or `git stash drop`) instead of a bare failure message, and a `git fetch` failure is surfaced as a warning rather than silently comparing against a stale `origin/main`. This step also now writes a `.saropa-sync.json` coordination marker (git-ignored) naming the current stage while a sync is in progress, for a future watcher-side integration to consume; nothing reads it yet.
- The publish script now supports `--headless` mode for agent and CI use. All interactive prompts (mode menu, version prompt, PAT entry, failure handling, local install) are bypassed when `--headless --mode <mode>` is passed. Version defaults to the auto-computed value (override with `--version`), PATs must be pre-set as env vars, and step failures follow the `--on-failure` policy (`abort` | `ignore` | `retry`). The retry policy now gives each step its own single-retry budget (a step that retried and then succeeded no longer causes the next step to escalate straight to abort on its first failure), and `--on-failure=ignore` can no longer skip past a failed Git sync or a failed release commit/tag/push — those leave the repository in a state that is never safe to build on top of, so they always abort.
- The publish script now supports `--json` for machine-readable output. When passed, the logo, headers, and subprocess stdout/stderr are suppressed and a single JSON object is emitted to stdout at exit containing the mode, version, exit code, step timing (name, duration, pass/fail per step), and (for full publishes) store URLs. Useful for agents and CI dashboards that need to parse results programmatically.
- The `publish-existing` mode now records a full structured result (version, timing, exit code) for `--json` output. Previously it fell back to a minimal dict without timing data.
- The publish script now supports `--json-file <path>` to write the JSON result to a file at exit. Unlike `--json`, this does not suppress terminal output, so an agent or CI job can watch colored logs in real time while still capturing machine-readable results. Can be combined with `--json` for both stdout and file output.
- Added automated tests for the publish pipeline covering `StepTimer.to_dict()`, `_record_result` structure, `_run_publish_existing` result recording, and headless abort-policy behavior.

---

## [1.8.0]

Leaner UI, smarter activation, and a batch of reliability fixes — the toolbar is decluttered, the right-click menu is faster, case-insensitive filesystems finally work everywhere, and background runs no longer hoard memory. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-8-0)

### Changed

- `Add to Project Shortcuts` is now a top-level entry on the Explorer right-click menu instead of being nested inside the `Workspace Shortcut` submenu, cutting the common "pin this file" action from three clicks to one. The submenu still holds it alongside the less-common actions (Add to Global Shortcuts, etc.) for parity with the editor context menu.
- The Shortcuts view title bar shows only Filter and Refresh inline now (down from up to six icons at once), matching VS Code's guidance to keep two to three actions in the title bar. `Run Any Shortcut`, `Open Schedule`, and the branch-visibility toggle moved into the `...` overflow menu; nothing was removed, only relocated.
- Extension activation is now prioritized by need: workspaces with a shortcuts file (`.saropa/saropa-workspace.json` or the legacy `.vscode/saropa-workspace.json`) activate first via `workspaceContains`; workspaces without one activate later via `onStartupFinished`, after higher-priority extensions have loaded. Combined with auto-generated `onView`/`onCommand` events, this gives VS Code maximum flexibility to order extension loading without breaking global scheduled shortcuts or custom config-dir setups.
- A background run's in-memory output capture (used for the completion toast, lint/test badge parsing, extract-and-copy, and "Diff Last Two Runs") is now capped at 1MB — the first 512KB plus the last 512KB, with a marker over the dropped middle — instead of growing without bound for the life of the run. A long-lived watch task or dev server that prints megabytes of output over hours no longer grows the extension host's memory unbounded; the Output channel itself still shows the full, untruncated stream live.

### Fixed

- Folder-relative path derivation (used when adding a shortcut, tagging a recipe, focus mode, and monorepo package-manager detection) no longer fails when a workspace folder's URI and a resolved file's URI disagree on casing — case-insensitive filesystems on Windows (NTFS) and macOS (HFS+/APFS) allow that, and the previous exact-case comparison would treat the file as outside its folder. Case sensitivity is now detected at runtime by probing the filesystem (not assumed from `process.platform`), so case-sensitive APFS volumes on macOS and case-insensitive ext4 on Linux are handled correctly. The path text shown or stored always keeps its original casing.
- Changing the configured shortcuts folder now recreates its file watchers at most once per burst of settings-change events, and only when the resolved folder actually changed — a settings-sync round-trip or a same-value write no longer tears down and rebuilds the watchers (briefly dropping watch coverage) for nothing.
- Ecosystem-aware auto-pin seeding at first activation no longer triggers one extra full rescan on top of the rescans its own config writes already trigger.
- The one-time "AI context default changed" notice no longer fires on fresh installs — only on upgrades where the old default actually applied.
- The Settings panel's revert-on-failed-save now restores the exact value a control held before that save attempt (a snapshot taken up front), rather than re-reading the configuration at failure time — the two could disagree if another change to the same setting landed while the failed save was in flight. The revert message is also skipped entirely if the panel was closed before the save finished, instead of posting into a webview that no longer exists.
- Removing a shortcut by any path (expiry sweep, file deletion, or set deletion — not just the explicit "unpin" command) now cleans up all per-shortcut tracking data: remembered prompt values, captured run output, lint/test badges, and routine briefs. Previously these maps leaked entries for the removed shortcut's id, and prompted values (persisted in workspace state) survived reloads indefinitely.

---

## [1.7.0]

Hardening pass on the bug-sweep fixes — stale defaults, missing guards, keybinding collisions — plus ecosystem-aware auto-pins and a proper "run selected shortcut" command. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-7-0)

### Fixed

- Added the `Run Selected Shortcut` command (resolves the Shortcuts view's current selection and runs it directly), bound to `Ctrl+Alt+R` when the Shortcuts view is focused. `Run Shortcut…` (the QuickPick over every shortcut) is now bound to `Ctrl+Shift+R` globally, so both commands are reachable.
- Pin-running keybindings (`Run Top Pin 1-5`, `Run Any Pinned Script`, `Focus Pins View`) no longer fire while typing in the editor or terminal — they now require neither to have focus.
- `Run Top Pin 1-5` moved from `Ctrl+Alt+1..5` to `Ctrl+Shift+1..5` to avoid colliding with `AltGr+1..5` on European keyboard layouts.
- The AI-context recipe check in `aiContextRecipes.ts` now falls back to disabled when the setting is unset, matching the manifest default, instead of assuming it is on.
- Byte-size formatting no longer shows `NaN` or `Infinity` for malformed or out-of-range inputs; it now falls back to a safe default.
- Removed the hardcoded `flutter.dance` default from the shortcut store's project-file groups — non-Flutter projects no longer see it.
- Package-manager detection now walks up parent directories to find the nearest lockfile, so it correctly identifies the package manager for projects inside a monorepo.

### Added

- `runSelectedShortcut` command to run whichever shortcut is currently selected in the tree.
- Ecosystem-aware auto-pin seeding at first activation, recognizing Flutter, Django, Cargo, and Go projects in addition to the existing defaults.
- A one-time notice on upgrade informing users that the `aiContext.enabled` default is changing to off.

### Internal

- Glob-pattern matching in the workspace hygiene scan now uses the shared `globToRegex` helper instead of a second, inline implementation that could drift from it.

---

## [1.6.13]

Thirteen bug fixes in one pass — package-manager detection, accessibility, i18n, sensible defaults, and cleanup of duplicated code across the board. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-13)

### Fixed

- A corrupt legacy `.vscode/saropa-workspace.json` no longer crashes activation — the migration step that reads it now skips a file it cannot parse (logging why) and continues checking the other known config locations, instead of throwing.
- "Run nearest script" now detects the project's actual package manager (pnpm, yarn, bun, or npm) from its lockfile instead of always running `npm run`, so the launched command matches what the project actually uses.
- The Launcher panel no longer rescans the project file list on every single file save in the workspace — rapid saves now coalesce into one rescan, cutting needless disk activity while you work.
- Changing the configured shortcuts folder at runtime now re-registers the config-file watcher for the new location instead of only watching the folders known at startup, so hand edits to the new folder's `saropa-workspace.json` trigger a refresh without a reload.
- Removing a shortcut now also clears its watch-cooldown and repeat-invocation-guard timestamps, instead of leaving them in memory for the rest of the session — long-running windows with frequent shortcut churn no longer accumulate stale entries.
- The Suite daily report now writes through the workspace filesystem API instead of Node's raw `fs`, so it saves correctly under Remote SSH, WSL, Containers, and Live Share. Locking a file now shows an explanatory message on a remote or virtual filesystem, where the OS read-only attribute cannot be toggled from here, instead of silently failing.
- Shortcuts tree rows now announce their live state (running, stopping, waiting on a dependency, paused, missing, not yet opened) to screen readers, the separator row announces as "Separator" instead of forty dashes, and the Launcher panel's right-click menu now identifies itself as a menu with proper item roles to assistive technology.
- Default auto-pin patterns and project file groups no longer assume a Dart/Flutter project — auto-pins now look for `package.json`, `README.md`, `Makefile`, and `.env.example`, and the project files "Project" group drops the Dart-only entries; the Flutter-only `Android`/`iOS`/`Web` groups are removed. Non-Dart projects now get useful results out of the box.
- The AI-context feature (scanning `.claude`, `.cline/tasks`, and similar chat-transcript folders) now defaults to off, so the extension never reads potentially sensitive session history without the user explicitly turning it on.
- The Shortcut Expiry submenu no longer carries the "(Time-Bomb)" label — it reads "Shortcut Expiry".
- File-size badges, the note size shown after saving, and the size-limit shown when setting a metric threshold now report a decimal for two- and three-digit KB/MB/GB values (e.g. "20.0 KB" instead of "20 KB") — four near-identical byte-formatting functions were consolidated into one, and this one rounds consistently with the process monitor and project-stats report, which already formatted this way.

### Added

- Default keybindings for the top 5 pinned shortcuts (`Ctrl+Alt+1`-`Ctrl+Alt+5`, `Cmd+Alt+1`-`Cmd+Alt+5` on macOS), adding the active file as a shortcut (`Ctrl+Alt+A`), focusing the Shortcuts view (`Ctrl+Alt+S`), and running any shortcut via quick pick (`Ctrl+Alt+R`) — previously only Peek (`Alt+P`) had a default binding.

---

## [1.6.12]

Closes the remaining path where a stray Enter could relaunch a script, and adds a backstop against any repeat launch of the same shortcut. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-12)

### Fixed

- Macro shell steps now also focus their terminal on launch (the same fix as 1.6.11, extended to `actionRunner.ts`'s shell-step terminal)
- A repeat launch of the same shortcut within half a second of the first is now ignored, guarding against any other focus-stealing path producing the same symptom

---

## [1.6.11]

Stray Enter no longer relaunches your script. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-11)

### Fixed

- Terminal now receives focus when a script launches, preventing an accidental Enter in the tree view from re-triggering the shortcut

---

## [1.6.10]

Pinned Windows scripts and executable files can now be run directly without extra interpreter setup. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-10)

### Fixed

- **Batch files and other Windows executables are recognized as runnable** — a freshly pinned `.bat`, `.cmd`, `.exe`, or `.com` file with no configured interpreter and no shebang is now offered as a run target instead of falling back to open-the-file, since the shell executes these directly without an interpreter prefix.
- **Configure Run panel's empty-command hint no longer says "opens the file"** for those same batch/executable file types — it now says the file runs directly, matching what actually happens when the command box is left blank.

---

## [1.6.9]

Fixes a bug where running a script "in an external window" would show the launched toast but never actually open a window. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-9)

### Fixed

- **External window launches now actually open the window** — the outer PowerShell wrapper no longer runs detached. VS Code's host process runs child processes inside a Windows Job Object that denies breakaway, so a detached wrapper's internal `Start-Process` call silently failed to create the target window (exit code 0, no error) while reporting success. The wrapper's own console is now hidden instead, so only the real external window is visible.

---

## [1.6.8]

This release adds standard dialog keyboard shortcuts, auto-generated names, and content-based tag suggestions to the Customize panel. The Launcher now includes a recent-workspaces quick-pick when no folder is open. Bug fixes address webview disposable leaks, unclosed stderr streams during failed process spawns, and silently swallowed PowerShell errors. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-8)

### Improved

- **Customize panel: name suggestion** — the name field pre-populates with a title-cased guess from the filename (strips extension, replaces underscores/hyphens with spaces), so the friendly name is one Save away instead of typed from scratch.
- **Customize panel: content-based tag suggestions** — "From file" chips suggest tags derived from the file's word frequency (excluding grammar and common programming keywords), weighted toward longer, more meaningful words.
- **Customize panel: color swatch selection** — the selected color swatch now shows a visible focus ring, making the active tint unmistakable in all themes.
- **Launcher: "No folder open" is now a clickable link** — clicking it opens a recent-workspaces quick-pick (up to 5 entries, most recent first) with a "Browse…" fallback that opens a file picker filtered to JSON config files. Selecting an entry opens the containing folder as the workspace. On first use (no history), the file picker opens directly.
- **Tree tooltip: tint color name** — hovering a shortcut with a custom tint now shows the color name (e.g. "Tint: Red") in the tooltip, confirming which color was applied without opening Customize.
- **Customize panel: keyboard shortcuts** — `Ctrl+Enter` (`Cmd+Enter` on macOS) saves, `Escape` cancels, matching VS Code's standard dialog conventions.

### Fixed

- **Custom color tinting now renders correctly** — user-selected tint colors from the Customize panel (the 20-swatch palette) now display their actual color in the launcher panel instead of falling back to gray when the webview cannot resolve extension-contributed CSS variables. Switching themes now refreshes tints immediately.
- **External window launches now surface errors** — if the outer PowerShell process fails to open a new window (e.g. `Start-Process` errors), the failure is now captured and shown as an error toast instead of silently swallowed after a false "launched" success toast.
- **Launcher: view-scoped disposable leak** — webview event listeners are now properly disposed when the launcher panel view is hidden and re-shown, preventing accumulated dead listeners across resolve cycles.
- **External launcher: stderr cleanup on spawn error** — the piped stderr stream is now destroyed when the child process emits an error event without a subsequent exit, preventing a resource leak on ENOENT/EACCES failures.
- **Customize panel: swatch selector hardened** — the CSS selector for color swatch lookup now escapes the color id, preventing a DOMException from corrupted config values.
- **Launcher: note path validation** — opening a note from the launcher now validates the path against the note store before opening, matching the same validation pattern files and watches use.

---

## [1.6.7]

Upgrades the daily routine experience with the visual Saropa Morning Brief and smarter standup digests that highlight actionable project growth over automated noise. Background runs are now quieter by default, and new settings allow power users to disable start-up notifications entirely. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-7)

### Added

- New "Show run toasts" setting (`showRunToasts`, on by default) — turn it off to suppress the "Running…" and "Launched…" start toasts across all run locations, for power users who rely on the output channel instead. Error and completion toasts from background runs are unaffected
- Saropa Morning Brief — a briefing screen that opens after a routine run with a verdict band ("All clear" / "Needs attention"), per-member cards with status glyphs and headlines, and one-click report access; the markdown summary remains on disk and one click away via the "Open full summary" footer button. The `Open Saropa Morning Brief` command opens the most recent brief at any time
- Share dropdown in the Morning Brief footer groups export actions (Copy as Markdown, Open in browser, Save as HTML) behind a single "Share" button; the primary "Open full summary" button remains top-level for quick report access

### Changed

- Standup digest classifies commits — security findings listed first, then features, fix groups by area — and folds generated churn (machine-translation sweeps, large chore commits) into a single summary line; the raw log stays one click away inside a details block
- Project stats leads with the day-over-day delta ("+3,412 lines, +12 files since the last report") instead of repeating the same static census every morning; the dominant-language share clause appears only when it moved by at least 0.5 percentage points
- A clean scheduled morning routine no longer opens the summary window; the completion toast and status-bar flash link it. Manual runs and any run needing attention still open it

### Fixed

- Running a script in an external window no longer shows two toasts ("Running…" and "Launched…in a new external window"); only the location-specific toast appears

### Internal

- Added JSDoc documentation to all 30 previously undocumented exports across 7 modules (ciStatus, overnightDelta, promptTokens, scheduleStatusBar, scheduleStatusBarActions, setParamsPanel, shortcutsTreeProvider)
- Split the 5 longest functions into named helpers: `setupSecondaryViews` (211 → ~20 lines), `writeRoutineSummary` (155 → ~40 lines), `handleLauncherMessage` (155 → ~50 lines), `buildAllItems` (90 → ~10 lines), and the `ShortcutTreeItem` constructor annotation branch
- Extracted `syncViewCount` and `CountProvider` into a shared `views/viewCount.ts` module, replacing 5 identical closures across `wiringViews.ts` (4) and `wiringWatchers.ts` (1); the view parameter uses a narrow structural type so any `TreeView<T>` is accepted regardless of `T`
- Morning Brief panel uses a webview-initiated ready handshake instead of a `setTimeout(50)` race; on tab restore the recreated script posts `ready` and the host responds with data, eliminating the timing race
- Error messages surfaced from brief export actions use `errorMessage()` to extract `.message` from Error objects, avoiding raw stack traces in user-facing toasts
- All brief file writes (temp files and save-dialog paths) use `fs/promises` consistently instead of mixing `vscode.workspace.fs` with Node FS
- Project stats marker embeds a version field (`v: 1`) so future format changes can be detected; `parseStatsMarker` rejects markers with `v` above the current version

---

## [1.6.6]

Quickly share notes in plain text, Markdown links, or rich HTML, and enjoy a cleaner, keyboard-navigable Launcher context menu with organized submenus. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-6)

### Added

- "Copy Note Content" inline button and context menu action — reads the full note file and copies it to the clipboard, with a toast naming the file. Files over 5 MB or with binary content are refused with a specific warning
- "Copy as Markdown Link" context menu action on notes — copies `[filename](relative-path)` for referencing notes in other documents
- "Copy as HTML" context menu action on notes — converts Markdown to HTML before copying, so pasting into rich-text editors (Slack, email, Google Docs) preserves formatting (headings, bold, italic, code blocks, links, lists, blockquotes, horizontal rules)
- Notes stat in the Launcher panel stat bar now shows even when the note count is zero, so the Notes pane toggle is always reachable

### Hardened

- Copy Note Content eliminates a time-of-check/time-of-use race by reading the file once and checking `byteLength` on the buffer, instead of running `stat` before `readFile`
- Binary detection now catches UTF-16 LE and BE byte-order marks before the null-byte scan, preventing garbled clipboard content from non-UTF-8 text files
- Copy as Markdown Link falls back to the bare filename when the note is stored outside the workspace (global notes), instead of embedding an absolute path that is non-portable
- Launcher webview context menu now groups Configure & Schedule, Appearance, and File Actions into hover-expandable submenus so the menu fits on screen; Open, Run, Rename, and Remove stay at the top level for quick access; full keyboard navigation (Up/Down to move, Right to open submenu, Left/Escape to close it)

---

## [1.6.5]

Manage all your extension preferences in one place with a dedicated Settings panel, and give your shortcut names a cleaner look with optional title-casing. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-5)


### Added

- **Settings panel** — a new "Open Settings" screen (`Saropa Settings`) surfaces every extension preference in one place, organized into sections (General, Display, Terminal, Suggestions, Recipes, Sound, Process Monitor, Hygiene, Project Files, Advanced), each setting with a live control and an info icon showing its description. A search bar at the top filters settings by name or description. Number inputs enforce the schema-defined minimum per setting. Accessible from the command palette, the Shortcuts view overflow menu, and a gear icon in the Launcher tab header.
- **Title-case display names** — a new `displayNames.titleCase` setting (off by default) strips the file extension, replaces underscores and hyphens with spaces, and capitalizes each word wherever a shortcut name appears. For example, `setup_arb_translate.py` becomes `Setup Arb Translate`. Only affects shortcuts without a custom label.
- **Centralized display-name resolution** — all surfaces (tree row, launcher card, panel titles, toasts) resolve shortcut names through one function (`shortcutDisplayName`) so the title-case preference applies uniformly.

---

## [1.6.4]

The Launcher panel now has a Notes pane, sortable pane headers, and a smarter schedule status-bar indicator with configurable lead time. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-4)

### Added

- Notes pane in the Launcher panel — shows project and global notes as cards with filename, relative time, and a content preview in the expanded drawer
- Notes stat chip in the header toggles the Notes section on and off
- Recipes stat chip in the Launcher header — shows the recipe count and toggles the Recipes section on and off, matching the other pane toggle chips
- Pane header click cycles the sort order: Grouped → A–Z → Z–A, with a sort indicator icon and label
- "Just ran" flash on the schedule status-bar indicator — after a scheduled run completes, the indicator shows a check mark and the completion time for 2 minutes, one click away from the report
- New `scheduleStatusBarLeadMinutes` setting controls how far in advance the status-bar indicator appears (default 30 minutes, set to 0 for run-time only, 1440 for always-visible)

### Changed

- Schedule status-bar indicator is now compact (time only, name in tooltip) and only appears within the configured lead-time window
- Recipes pane icon changed from clock to lightbulb to distinguish it from the scheduled-run count

### Removed

- Chevron collapse controls from Launcher pane headers — replaced by the sort-cycling click and the header stat chip toggles

---

## [1.6.3]

The Launcher panel gets a usability overhaul with new section visibility toggle chips, a convenient one-click reset button to restore hidden panes, and a smoother startup experience with a new loading indicator. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-3)

### Added

- An eye-icon reset button appears in the header when any section is toggled off — one click restores all sections to visible

### Changed

- Launcher panel shows a loading indicator on startup instead of a blank header until data arrives
- Launcher header stat chips are now section visibility toggles (on/off) instead of pane filters — each chip independently shows or hides its section, with dimmed styling when off
- The "scheduled" count is now an informational label (not a toggle), since scheduled cards live inside My shortcuts
- Removed the folded-sections strip; pane visibility is controlled entirely from the header stat chips

---

## [1.6.2]

A brand new Notes view in the sidebar lets you manage project-scoped and global markdown notes, and collapsed launcher sections have been streamlined into a cleaner segmented bar that peeks titles on hover. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-2)

### Added

- Notes view — a 6th tree view in the sidebar for persistent, on-disk notes (Markdown by default). Notes are project-scoped (stored in `.saropa/notes/`, shareable via the repo) or global (stored in extension data, available in every workspace). Single click opens, context menu offers rename and delete. A file system watcher keeps the tree in sync with external changes
- "New Note" and "New Note from Clipboard" commands for creating notes with an optional scope picker (project vs global)
- "Open Notes Folder" command to reveal the notes directory in the OS file manager (creates the directory first if it does not exist)
- Hover preview on note tree items — lazily reads the first 5 lines of the file and shows them in a Markdown tooltip
- Filename validation blocks Windows reserved device names (CON, NUL, PRN, AUX, COM1–9, LPT1–9) and trailing dots or spaces
- Drag-and-drop between groups in the Launcher panel — drag a shortcut card onto a different group header within My Shortcuts to move it there, with visual drop-target highlighting during the drag. Drop a card onto another card to reorder within or across groups (the dragged card inserts before the target)

### Changed

- Collapsed launcher sections now render as a connected segmented bar (icon + count per segment) instead of separate rounded pills, reducing visual clutter in the folded strip
- Hovering a collapsed segment for 300ms peeks the section title inline; moving the mouse away or clicking hides it again

---

## [1.6.1]

The bottom-panel tab is now called "Saropa Workspace" to match the extension, complete with a new subtitle and a command palette entry so you can still easily find it by searching for "launcher". [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-1)

### Changed

- The bottom-panel tab is now titled "Saropa Workspace" instead of "Saropa Launcher", matching the extension name
- The panel view now shows a subtitle ("Search and launch shortcuts from the Panel") to distinguish it from the sidebar

### Added

- "Show Launcher Panel" command in the command palette, so users who search for "launcher" still find the bottom-panel shortcut surface after the tab rename

---

## [1.6.0]

**Overview** — The project config moves from `.vscode` to `.saropa` (migrated automatically), collapsed launcher sections fold into a draggable pill strip, daily routines can be enabled in one batch from a new quick-setup wizard, and the right-click menu is reorganized into submenus so it fits on screen. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-6-0)

### Added

- "Set Up Daily Routines" quick-setup wizard — an inline button on the Daily Routines folder header opens a multi-select picker listing every detected routine with its scheduled time, so multiple routines can be enabled in one batch instead of promoting and enabling each one individually
- Drag a card onto a folded section's pill in the Saropa Launcher to file it there: drop a recipe or a project file on **My shortcuts** to adopt it, or any file-backed card on **Watches** to start watching that file. Eligible pills light up the moment the drag starts, so there is no need to hover each one to find out which accept. Sections that are detected or scanned rather than curated (Recipes, Project Files, Scripts) accept nothing
- Drag a folded section's pill onto another to rearrange the strip; the arrangement is remembered across reloads
- A manual shortcut whose path matches an auto-pin pattern now shows a distinct filled-pin icon (yellow tint) and a tooltip explaining that removing the manual shortcut will bring back the auto-seeded one — makes the auto-pin deduplication visible instead of silent

### Fixed

- Auto-shortcuts (e.g. `pubspec.yaml` from autoPins patterns) no longer duplicate a manually added shortcut that targets the same file — the auto-shortcut is suppressed when an explicit shortcut with the same path already exists

### Changed

- New `saropaWorkspace.configDir` setting controls which directory holds the project config file (`saropa-workspace.json`). Defaults to `.saropa`; change to `.vscode` for the pre-1.6 location or any other directory for monorepos where `.saropa` collides with a package. Existing config migrates automatically on activation
- The "Edit Shortcuts Config (JSON)" command now checks all known legacy locations before creating a fresh config, preventing a race where an empty file could shadow un-migrated data
- Concurrent refresh calls (e.g. from migration write+delete triggering the file watcher) are now coalesced by a re-entrancy guard instead of running in parallel
- Renamed the "Scheduled" recipe category to "Daily Routines" — the old name implied the user had scheduled 13 items, when they are auto-detected suggestions that seed disabled
- Daily Routines recipes no longer duplicate onto the Recommended shelf, since they are already visible in their own category group
- Collapsed sections in the Saropa Launcher panel (Recipes, Watches, Project Files, Scripts) now gather into a strip of compact pills instead of leaving cut-off section headers with stray underlines scattered in the empty space beside the open section. Each pill keeps its section icon and count, states what it opens on hover, and reopens the section on click; on a narrow panel the pills stack onto their own lines. A search still reveals a folded section's matching cards at full width
- Tree row description for file shortcuts now shows only the parent directory (e.g. `lib/l10n`) instead of the full path including the filename, since the filename is already the row label. Shortcuts with a custom label still show the full path. Root-level files with no parent directory show no path detail
- Reorganized shortcut right-click context menu: most actions now live inside submenus (Output & Logs, Configure & Schedule, Appearance & Tags, File Actions, Manage & Create) instead of as a flat list, so the menu fits in the window. Only Open, Run, Stop, and Copy Path remain at the top level alongside the submenu entries. The Manage & Create submenu also appears on annotation rows (comments and separators) so Add Comment and Add Separator remain reachable from those rows

### Internal

- The publish audit now warns when the overview line mentions fewer clauses than the section has subsections, catching a stale summary before it ships

---

## [1.5.27]

**Overview** — Sweep runs now show green and red trend deltas so you can immediately see if your codebase is getting cleaner or messier, multi-root workspaces clearly label which folder owns each shortcut, and external terminals now default to modern PowerShell 7+. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-27)

### Added

- Multi-root workspace attribution: project shortcuts now show which workspace folder owns them (in the row description and hover tooltip) when two or more folders are open, so it is clear which `.vscode/saropa-workspace.json` each shortcut lives in
- Sweep trend direction: after a second lint or test run, the row description and hover tooltip both show a ▲/▼ delta so it is visible whether the codebase is getting cleaner or messier without hovering or opening a full history
- Color-coded sweep delta: file shortcuts whose lint or test issues improved since the last run are tinted green; those that worsened are tinted red — visible in the tree row label, the Explorer, and open editors via a `FileDecorationProvider`. Decoration refreshes are debounced (200 ms trailing edge) so a routine running several scripts coalesces into one repaint

### Fixed

- External terminal windows now open in PowerShell 7+ (pwsh) when installed, instead of always using the legacy Windows PowerShell 5.1 blue console. The resolved shell is cached for the session, the outer spawn uses the absolute path, and package-manager `.cmd` shims are rejected so only a directly-spawnable `.exe` is accepted. The output channel log line now shows which PowerShell edition was used (e.g. `[external, pwsh.exe]`)

### Internal

- `ShortcutTreeItem` constructor now takes a named options object (`ShortcutTreeItemOptions`) instead of 14 positional parameters, making call sites self-documenting and future fields safe to add

---

## [1.5.26]

**Overview** — The number badge on the sidebar icon is gone for good. It could show a count of shortcuts you had not opened yet, or of new files across your watches, but on the icon it was just a bare number with nothing saying what it counted — and clicking the icon never cleared it, because opening the sidebar does not open a shortcut or read a changed file. Counts now live on the row that names them ("Deploy 1"), where they mean something, and a shortcut you have not used yet still carries a dot until you open or run it. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-26)

### Removed

- Both activity-bar count badges on the Saropa Workspace icon: the untapped-shortcuts count and the unseen-watched-files total. VS Code merges every view's badge onto the one container icon, so the number lost the view that gave it meaning, and clicking the icon only opens the sidebar — it never consumed what was counted, so the badge outlived the gesture that looked like it should clear it. Counts remain per-row in the Watches view and the tree groups, and unused shortcuts keep their leading dot.

---

## [1.5.25]

**Overview** — Your morning report now tells you whether it needs you. It opens with a verdict — all clear, or the things that need attention — followed by one line per check, and the raw output moves out of the way instead of filling the page. A new Build status check leads it off, so a build that broke overnight is the first thing you see. Each check states its finding in one line at the top — commits, changed files, uncommitted work — and the raw output moves out of the way instead of filling the page. And a routine that can no longer find one of its steps now says so, instead of quietly reporting a clean morning.  [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-25)

### Added

- Five new **bundled scripts** in the Scripts sidebar — each with a detailed description visible on hover and in the Launcher card drawer, so users can see exactly what a script does before running it:
  - **Clean leaked Dart processes** — enumerates every dart-family process on Windows, classifies each as a live service (language-server, tooling-daemon, devtools) or a leaked host (orphaned flutter_tools, dartvm, flutter_tester), reports the split, and terminates only the leaked set. Runs with --yes by default; use Set Params for --dry-run or --include-dds.
  - **Run Flutter tests (safe)** — kills orphaned flutter_tester.exe processes that keep native-asset DLLs locked (the recurring "flutter test always times out on Windows" problem), then runs flutter test --no-pub. Defaults to the whole test/ directory when no paths are specified, so it is schedulable.
  - **Daily Git change report** — generates a structured JSON report of recent changes to Dart, JSON, YAML, asset, and localization files, including per-file diffs, widget info, dependency changes, code-analysis hints, and related test files. Requires PyYAML.
  - **Repair Flutter SDK** — comprehensive repair: terminates locked processes, deletes the SDK cache, clears analyzer plugin and VS Code extension caches, cleans the pub cache, rebuilds via flutter doctor, and restores dependencies.
  - **Flutter dependency report** — read-only dependency health report showing project info, the full dependency tree, outdated packages, and overrides. Optional --interactive or --upgrade flags via Set Params. Requires PyYAML.
- New **Build status** morning check: the most recent CI runs, so a build that broke overnight is the first thing the report tells you. It leads the Morning routine — whether the code currently builds outranks every measurement below it. Requires the `gh` CLI and a GitHub remote. It answers three questions rather than one:
  - **When it broke** — it names the commit CI went red at and the last one that passed ("CI red since `f78f7d8a0` (4 runs)"), found by walking back through the run history it already fetched. A project where nothing in that history ever passed is reported as its own state, since that points at the pipeline rather than at a change that broke it.
  - **Why it failed** — GitHub's failure annotations, so the report gives the file and line rather than only the verdict.
  - **Whether it could look at all** — a missing or signed-out `gh` is an attention item naming `gh auth status`. It never reports "no failures" when the truth is "could not check".
- New **Since yesterday** morning check: commits in the last day (and how many were someone else's), files changed, lines added and removed, and the change in TODO/FIXME markers. It reports the *change*, not the level — a number that reads the same every morning tells you nothing. Nothing is remembered between runs: the comparison is made against the commit that was current a day ago, so the baseline is exact, needs no stored state, and still works on a fresh clone or a new machine. As with Build status, a folder where git cannot answer says so as an attention item rather than reading as a quiet day.
- The **routine summary now opens with a verdict** — `Needs attention (2)` or `All clear` — followed by what needs action, then everything that merely informs under an "Also ran" heading. A quiet morning produces a short document; a bad morning grows to fit the problem. The report no longer renders the same whether or not something is wrong, which was the reason it stopped being worth opening.
- Reports now distinguish a finding that **needs action** from one that only informs, and the routine summary sorts and counts on that: failing CI and uncommitted work ask for attention, while commit history and project size simply report.
- Reports now open with a **headline** — one line stating what the report found, above the detail. A git digest reads "12 commits · 47 files changed · +5,102 / -2,761"; uncommitted work reads "7 uncommitted files"; an empty result says "Nothing to report" rather than leaving you to infer it from a blank block. The headline is derived from the captured output, so a hand-written shortcut that captures the same kind of output gets one too, and no per-report configuration can drift out of date.
- A **routine summary now leads with every member's headline**, as a list above the collapsed member sections. The one document a routine opens states all of its answers on the first screen; the full output stays one click away in the section below.
- New **Set Params…** editor for any shortcut or bundled script that asks a run question (`${prompt:}`/`${pick:}`/`${pickFolder:}`). Since these values are now set up once and reused silently on rerun, the only way to change one was to run it again and answer differently, or clear extension storage by hand. Set Params opens a small form listing every question with its current answer, editable and saved without running anything — reachable from a shortcut's context menu, a Scripts-view row, or a Launcher card. A row with nothing to configure gets a named "nothing to set" message instead of an empty form. Each answered field also has a **Reset to unanswered** action, so the next run asks fresh instead of reusing a value you want to reconsider — distinct from editing it to a new fixed answer.

### Fixed

- **Bundled script hardening** — five reliability fixes across the newly bundled scripts:
  - `run-test` no longer passes an empty string arg when the user leaves the prompt blank — it strips empty tokens and falls back to the whole `test/` directory as intended.
  - `flutter-sdk-repair` temp directory now derives from the workspace drive, not the extension install drive — prevents creating temp files on the wrong volume when the extension is installed on a different drive than the project.
  - `daily-report` catches a missing PyYAML with a clear error message and exits cleanly instead of crashing with an ImportError.
  - All scripts that import `saropa_branding` now degrade gracefully when the shared module is absent (no-op fallbacks for logo, ANSI helpers, and color printers).
  - `__pycache__` and `.pyc` files excluded from the VSIX package.
- **Script sync drift detection** — each library script now declares a `syncFrom` path pointing to its canonical upstream source. The Refresh Scripts command compares bundled copies against those sources and shows a warning toast naming every script that has diverged, so upstream changes are not silently lost.

### Changed

- The **Standup digest** no longer prints a full diffstat for every commit. A single day with a large generated change (a translation sweep, a lockfile refresh) produced hundreds of file rows per commit and buried the day's actual work. It now lists each commit's subject with one summary line of files changed and insertions/deletions.
- **Sunrise project stats** reports only what a line-count table can say. Zero-line files (images, fonts, archives, binaries) no longer take a row each — they collapse into one line giving their file count and total size. The table shows the ten largest source languages, ranked by lines, and states how many further languages were folded into the total rather than dropping them silently.
- **Sunrise project stats** no longer repeats the last 30 commit subjects. The Standup digest reports the same history, and in the Morning routine the two sections sat directly on top of each other.
- The stats **contributor shortlog** appears only when more than one author committed in the window, and empty git sections are omitted rather than rendered as an empty code block with a "(none)" placeholder.

### Fixed

- A morning check's finding is now read only from the top of its report, not from anywhere in the file. Captured output that happened to contain a line shaped like a finding — a commit subject or a lint message — could previously be lifted into the routine's verdict and credited to the check that merely quoted it.
- **Since yesterday** now says how long it has been quiet ("Nothing changed in the last day — latest commit 3 days ago"). A fixed one-day window reported a normal Monday morning as a bare "nothing changed", which reads like a check that failed to run. It also counts a commit as yours when either the configured email *or* name matches, so a GitHub noreply address or a second machine no longer inflates the "by others" count, and a repository with no commits yet is reported as new rather than as a broken tool.

- Removing a shortcut now unlinks it from every routine that ran it. A removed recipe stays suppressed by its recipe id, so a routine still listing it could never resolve that member again — it reported "Shortcut not found" on every run, with no way back to a working state except editing the project JSON by hand. Routines already broken this way repair themselves on the next load: a member naming a recipe that is currently suppressed is unresolvable by definition, so it is dropped rather than failing forever.

- A routine whose member shortcut has been removed or renamed now **fails** rather than reporting success. The member was already listed as "Missing" in the summary, but because it did not count against the run, the routine scored a clean success, painted a green badge, and never opened the summary — so the "Shortcut not found — edit the routine to re-link or remove this member" note sat unread in a file there was no reason to open. The routine now badges red, opens its summary, and surfaces a failure notification naming it. The member still reads as "Missing", not "Failed", so the report distinguishes a broken link from a step that ran and failed.
- **Organize output folder** now opens a folder-browse dialog for the target folder instead of a bare text box, defaulting to the workspace root — the prior free-text prompt gave no clue what shape of path was expected, which was itself part of why the folder was easy to misconfigure. The folder is now also set up once: the dialog opens on the first run, and every run after that silently reuses the same folder instead of asking again, matching how a bundled script is meant to be used. Backed by a new general-purpose interactive run token, `${pickFolder:Label}`, alongside the existing `${prompt:...}` and `${pick:...}`, and by resolving bundled-script tokens from memory by default (a user shortcut still gets a fresh prompt each run unless "Run with Last Parameters" is used).

---

## [1.5.24]

Add folder safeguards to the organize script folder. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-24)

### Fixed

- **Organize output folder** no longer defaults to the current directory or accepts a blank folder answer — a target folder is now required, and the script refuses to run against its own install directory or a repository root (a `.git` folder or git worktree/submodule file directly inside the target), even when launched by hand outside the extension. Closes a real incident where a bare, argument-less run reorganized the script's own bundled source files. A `--force` command-line flag overrides the refusal for the rare legitimate case, printing a named warning before proceeding.

---

## [1.5.23]

Browse and run your bundled scripts directly from the new sidebar or Launcher panel, complete with smart warnings if you're missing a required tool and polished button styles. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-23)

### Added

- New **Scripts** sidebar view: browse the bundled script library grouped by tag, with an inline Run button per script. The Run command synthesizes a shortcut from the manifest entry and routes through the existing run pipeline (interpreter resolution, token expansion, terminal/background routing all work unchanged). A Refresh command reloads the manifest.
- New **Scripts** section in the Saropa Launcher Panel: bundled scripts appear as tinted cards alongside shortcuts, recipes, watches, and project files, with a Run head button and a header filter chip showing the script count.
- Scripts declaring tool requirements in the library manifest (e.g. device-connect's `adb`) now get a pre-flight PATH check before running: a missing required tool shows a named diagnostic toast instead of a mid-script terminal failure. A tool marked optional never blocks the run.

### Fixed

- An expanded launcher card's head Open/Run button now renders identically to the drawer buttons below it: same internal padding, same total height (a matching border thickness), and same icon size. Collapsed cards keep the compact icon-only button. Each shared value is defined in one place alongside the shared label size, so the two button styles cannot drift apart.

---

## [1.5.22]

**Overview** — One report for your whole day across the Saropa tools. "View Suite Daily Report" shows what ran, what failed, and what the other installed Saropa extensions (Log Capture, Lints, Drift Advisor) saw today and yesterday — all read from your machine, nothing sent anywhere. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-22)

### Added

- New bundled **script library**: the extension now ships a set of self-contained, ready-to-run developer scripts, each its own folder with an editable run config, tags, and a declared list of the command-line tools it needs. Two to start: **Organize output folder** (sorts a folder's loose files into dated `YYYY.MM/YYYY.MM.DD` subfolders and prunes the empty folders left behind) and **Connect a device for debugging** (connects a physical Android device to Flutter over Wi-Fi or USB, mirrors the screen with scrcpy, and reports battery/charging health — asking before installing its Python dependencies, and telling you up front if a required tool like `adb` is missing). A dedicated Scripts view to browse and run them from the sidebar is coming next.
- New **View Suite Daily Report** command: a read-only Markdown summary with an executive summary, a Trouble section (failures and high-impact items only), today's Workspace shortcut activity, and a per-tool section for each installed Saropa Suite extension that exposes the versioned `getDailySummary` exports API (today and yesterday). Tools that are absent or predate the API are simply omitted — a solo install renders a workspace-only report. Also reachable from the Diagnostics submenu.

### Changed

- The routine summary is now the day's actual content, not an execution table. The one document a routine opens merges each member report's full body in as a section (the standup digest, project stats, PR queue — readable in place, with a link to each source file), instead of a table of statuses, durations, and links. Execution state appears only when something went wrong: a failed or missing member gets one attention line at the top saying what happened and what to do. A clean run reads as pure content.
- Routine summary sections are collapsible: each member's content sits in a click-to-expand block, so a multi-member morning report opens as scannable one-line headers — and a failed member's section arrives pre-expanded. Failure details are flattened to one bounded line (the full error stays in the output channel), and a member report that is not Markdown (a .log or .txt) is shown as preformatted text instead of being mangled as prose.
- The Suite Daily Report guards against a hung sibling extension: any single sibling activation or summary call past five seconds is dropped and that tool's section is omitted, instead of the whole report hanging.
- The Suite Daily Report names a version-skewed tool instead of hiding it: an installed Suite extension reporting a newer data format than this version understands gets a one-line note under the executive summary ("update Saropa Workspace to include its section") rather than silently vanishing. Collecting the summaries also shows a status-bar progress note while siblings are polled.
- New **Saropa Suite daily report** recipe (scheduled ritual, default 06:30, seeds disabled): writes the Suite day summary as a dated report file, and joins the Morning routine as its closing member — so yesterday's debug sessions, lint health, and database anomalies merge into the same one morning document as the standup and stats.

### Fixed

- Launcher card buttons now share one label size: the Run/Open button on a card's header rendered its text larger than the Open/Copy path buttons in the expanded drawer; all launcher buttons now use the drawer's smaller size, defined in one place so the two cannot drift apart again.

---

## [1.5.21]

**Overview** — The "you've opened this file a lot, want a shortcut?" prompt used to fire while you were just flipping between files during normal work. Now it counts a file at most once every half hour, needs more opens before it asks, and lets you shut off a whole file type ("Ignore .dart") straight from the prompt. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-21)

### Added

- The open-often shortcut suggestion now offers "Ignore .ext" alongside Add shortcut and Don't ask again. Choosing it adds that extension to the new `saropaWorkspace.suggestions.ignoreExtensions` setting, so files of that type are never suggested again.
- New `saropaWorkspace.suggestions.debounceMinutes` setting (default 30): a file re-focused within this window counts once, so the count tracks distinct working sessions rather than tab flipping.

### Changed

- Re-focusing the same file (search, go to definition, tab flipping) no longer inflates its open count — a per-file cooldown collapses a burst of re-focus into a single count. This stops the suggestion firing during ordinary development.
- Raised the default open-count threshold before a suggestion appears from 6 to 10 (`saropaWorkspace.suggestions.openThreshold`).

---

## [1.5.20]

**Overview** — A morning routine used to fling open a tab for every check it ran and keep the one summary that ties them together closed. Now it opens exactly one document: the summary, with a link to each check's report. The "next scheduled run" item in the status bar also stops being a dead end — click it to open that report, change the time, run it now, turn the schedule off, or hide the item for good. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-20)

### Added

- Clicking the next-scheduled-run status-bar item opens an action menu: open the last report, open the Saropa Schedule screen, run it now, reveal it in the Shortcuts view, change when it runs, turn its schedule off, or hide the item. It previously only revealed the shortcut in the tree, which answered none of the questions the item raises.
- A new `saropaWorkspace.showScheduleStatusBar` setting hides the next-run indicator. Hiding it stops the indicator only; scheduled runs continue.

### Fixed

- A routine now opens exactly one document — its summary, which links every member's report — instead of one editor tab per member. Members run with their own report auto-open suppressed. The suppression covers that routine's own run only, so a report you open by hand while a scheduled routine is working still opens.
- Turning a schedule off from the status-bar menu keeps the time or cron it was set to, rather than writing back whatever the schedule held when the menu opened.
- A routine opens its summary on every run, not only when a member failed. A clean run used to finish silently, leaving no way to reach the reports it had just written.
- Both status-bar items now name themselves, so VS Code's own right-click "Hide" menu says which one it will hide. They both read as the extension's display name before.

---

## [1.5.19]

**Overview** — Running a second script while an earlier one was still busy used to type its command straight into that first script's terminal instead of opening its own. Every run now opens its own fresh terminal tab, so scripts running at the same time — or the same script run twice in a row — never collide. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-19)

### Fixed

- Running a shortcut in the integrated terminal now opens a brand-new terminal tab every time instead of reusing one shared terminal for every run. Launching a second script while the first was still busy (a long process, a prompt waiting on input) used to send the second script's command line into the first script's terminal instead of a new one.

---

## [1.5.18]

**Overview** — In the Saropa Launcher, a project file card now shows its Open icon even while the card is collapsed, so you can open the file in one click without expanding it first — the same one-click Open the files in My shortcuts already had. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-18)

### Changed

- Project Files launcher cards lead with an **Open** head button, so the go-to-file icon is visible in the collapsed grid instead of only after expanding the card (matches a document shortcut in My shortcuts). The Watches pane keeps its expand-then-act model, because opening a watch also clears its unseen counter.
- The launcher's drawer action buttons (Open, Copy path, Pin, Schedule) are 1px taller so their label text sits centered against the button's icon.

### Internal

- Reorganized the extension's largest source files (the launcher, dashboard, and planner webviews; the shortcut store; the run-configuration and folder-watch commands; activation wiring) into smaller, single-purpose modules, broke up the longest functions into named helpers, and added explanatory comments to every previously undocumented exported symbol. No behavior change.

---

## [1.5.17]

**Overview** — The number badge on the sidebar icon (the count of shortcuts you had not opened yet) is gone. Opening the sidebar does not "use" a shortcut, so the number would not clear when you clicked the icon, and on its own it never said what it was counting. The small dot next to a shortcut you have not opened or run yet stays — it marks the exact rows without needing an aggregate number. Daily reports also read far better now: command output is shown in proper code blocks instead of running together, the morning routine's summary links straight to each report it ran, and a pubspec project gets a dependency-freshness report that lists only the packages that are actually out of date. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-17)

### Added

- Pubspec dependency-freshness report that lists only the packages behind their latest version — up-to-date dependencies are omitted, so the report is just the items you can act on. Built by parsing `dart pub outdated --json`, it opens only when something is stale and flags discontinued packages inline.
- The morning routine now includes the tech-debt/TODO harvest and the dependency-freshness check as members, so the daily report covers lint issues, TODO markers, and out-of-date packages — not only the git and PR digest.

### Changed

- Running a shortcut in an external window (the "new OS window" location) now opens a PowerShell window instead of a plain `cmd.exe` one, and the command is seeded into that window's history — so after it runs you can press up-arrow to rerun it in the same window without retyping. `cmd.exe` could not do this: a command it runs at launch never enters the up-arrow history. The window still cd's to the shortcut's folder first and stays open after the command finishes. Note: because the shell is now PowerShell, a command that relied on `cmd`-only syntax (`%VAR%`, `dir`, `&` chaining) may behave differently.
- Scheduled reports (standup, end-of-day, tech-debt, branches, journal, PR queue) now render the captured command output inside a fenced code block, with a cleaner Markdown header. A `git log --stat` or `git status` dump no longer renders as mangled prose; an empty result reads as an explicit "No output." line.
- The morning-routine summary now carries a Report column that links each member's own report relative to the summary file, so the summary is the one clickable index over the day's sub-reports.

### Removed

- The activity-bar count badge on the Shortcuts view. It counted shortcuts not yet opened or run, but clicking the sidebar icon never cleared it (opening the view is not opening a shortcut) and the bare number did not convey what it referred to. Repeated fixes to the counting logic left that mismatch, so the badge is removed entirely. The per-row "untapped" dot remains as the discovery cue.

---

## [1.5.16]

**Overview** — Right-click a script shortcut and choose "Duplicate with Argument" to make a second copy that runs the same file with a different argument — the new item is named after the original with the argument added (for example "setup_arb_translate.py -o"), and you can rename it. The sidebar count badge for unused shortcuts now clears to zero once you have opened or run every shortcut. Comment and separator rows are no longer counted, so a divider in your list can no longer leave the badge stuck on a number you could never clear. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-16)

### Added

- "Duplicate with Argument" on a file shortcut's right-click menu (under the configure/run submenu): prompts for an argument line — pre-filled with the shortcut's current arguments — and a name that defaults to the original name with those arguments suffixed. The duplicate points at the same file and keeps the source's run configuration (interpreter, working directory, environment, run location), changing only the arguments and the name. A duplicate of a screen-share-protected shortcut stays protected. It deliberately does not inherit the source's schedule or triggers, so a run variant never double-schedules the script. The new item is inserted directly below the original.

### Fixed

- The activity-bar untapped-shortcut badge counted comment and separator rows, which have no open/run action and so could never be marked used — leaving the count stuck above zero permanently and pointing at rows that show no marker. Annotation rows are now excluded from the count, matching the leading-dot marker (which already skips them), so the badge clears exactly when every actionable shortcut has been used.

---

## [1.5.15]

**Overview** — Python shortcuts configured with the Unix `python3` name now run on Windows instead of failing with "Python was not found." [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-15)

### Fixed

- **A `python3` shortcut now runs on Windows.** On Windows the bare name `python3` is only a Microsoft Store alias stub that prints "Python was not found" instead of running, so a shortcut configured with the Unix interpreter name (in its Run command or a `#!/usr/bin/env python3` shebang) never reached a real interpreter. A leading `python3` is now rewritten to `python` on Windows, preserving any trailing flags (`python3 -u` becomes `python -u`). A versioned name (`python3.12`) or an absolute interpreter path is left exactly as you wrote it.

---

## [1.5.14]

**Overview** — A brand new Schedule dashboard keeps track of your automated runs (and catches up on missed ones), plus you can now pin one-click shortcuts to your essential project websites. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-14)

### Added

- **A Schedule screen that shows every scheduled shortcut at a glance.** A new **Open Saropa Schedule** command (and a calendar button in the Shortcuts view's title bar) opens one screen listing every shortcut with an enabled schedule, each with its next run, whether its last run succeeded, failed, is overdue, or has not run yet, and a one-click **Open report** link to the report that run wrote. A **Run now** button runs any item on the spot. The screen updates itself live as runs complete.
- **Scheduled runs now tell you how they went.** When a scheduled shortcut or a routine (a recipe of recipes, like a morning routine) finishes, it shows a toast naming the shortcut and its outcome, with an **Open report** action when it wrote one — successes are no longer silent. Failures still open their report automatically.
- **Catch up runs missed while VS Code was closed.** Each schedule now has a **Catch up missed runs** option in the Schedule editor. When on, a run that was due while the folder was closed runs once the next time you open it. When off (the default), missed runs are not run silently — they are marked **Overdue** on the Schedule screen and offered in a startup prompt with a **Run now** action, so nothing heavy fires unexpectedly.

- **Website (URL) shortcuts you can add by hand.** A new **Add Website (URL)...** command (in the Shortcuts view's add menu, in both project and global scope) lets you pin any website — the project's GitHub page, a staging dashboard, a docs site — alongside your file and script shortcuts. Enter the address (a bare `github.com/saropa` is treated as `https://`) and an optional display name. A **single click opens the site directly** in your browser, the same one-click gesture a file shortcut uses; a website is safe and instant, so it does not take the show-info-first path the heavier script and command shortcuts use. The shortcut carries a blue link icon and can be grouped, tagged, renamed, and reordered like any other.
- **Find the project's websites for you.** A new **Add Website Shortcuts from Project...** command (also in the add menu) reads the addresses your project already declares — the repository page, issues, releases and CI from the git remote, the deployed site and package/marketplace listing from `package.json` / `pubspec.yaml` / `pyproject.toml`, and the docs site from `mkdocs.yml` — and offers them in one checklist. Every address is pre-checked, so you confirm with Enter or uncheck the few you do not want; each pick becomes a project website shortcut. Addresses you already pinned are left out, so running it again only shows what is new. It reads these known files directly — it does not scan your source for links — so the list stays short and relevant.

---

## [1.5.13]

The Sunrise project stats recipe no longer hangs, and every dated report is now filed in a per-day folder named with the date. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-13)

### Changed

- **Dated reports are now grouped into a per-day folder.** Instead of every report landing loose in `reports/`, each one is written to `reports/<date>_workspace/` — for example `reports/2026.06.29_workspace/2026.06.29_workspace_100046_project_stats.md`. The `workspace` tag sits right after the date in both the folder and the file name, so a day's standup, branches, stats, PR queue, and morning-routine reports sit together and are identifiable when several tools share one `reports/` folder. The Trends tab still finds them: report discovery now scans the per-day folders as well as any older loose reports, so existing history is not lost.

### Fixed

- **The "Sunrise project stats" recipe could hang forever on "Collecting project stats".** Its contributor summary ran `git shortlog` without a commit range; with no range, git reads commit data from standard input and, run from the extension, sat waiting on a pipe that never closed — the notification stuck and the git process idled at 0% CPU. The command now passes an explicit `HEAD` range so it walks history instead, and every git call in the recipe carries a 30-second timeout so no sub-command can stall the report again.

---

## [1.5.12]

Documentation catch-up so the README reflects the launcher and Project Files work from recent releases, plus the Watches view now lists only the watches that belong to the project you have open. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-12)

### Changed

- **The Watches view shows only this project's watches now.** A watch belongs to the project that contains the folder or file it watches, and that project always sees it. Other projects' watches no longer appear here at all — the confusing "not alerting here" rows are gone. A watch you deliberately want everywhere can be marked **global** (Manage Folder Watches → "Make global"); a global watch shows in every project with a globe icon and a "global" note so it is never mistaken for a local one.
- **README Screenshots section now shows a screenshot.** The "Screenshots are coming" placeholder is replaced with an actual screenshot of the sidebar and launcher, served from an absolute raw GitHub URL so it renders on the VS Code Marketplace.
- **README now describes the launcher as it actually is.** The overview was rewritten for the current four-pane board (My shortcuts, Recipes, Watches, Project files) with its header — project name, version, and click-to-filter counts — per-pane icons, the search box with the count tucked inside, and cards that lead with Run or Open per file. It also drops the stale "Copy as Saropa Link" launcher-menu item that no longer appears on launcher cards.
- **README documents Project Files area grouping and the renamed setting.** The Project Files entry now notes the Project / Android / iOS / Web grouping, and the settings table replaces the removed `saropaWorkspace.projectFiles.files` with `saropaWorkspace.projectFiles.groups`.
- **The schedule editor tab is now titled "Saropa Workspace Scheduler".** The per-schedule editor, previously "Saropa Schedule: {name}", reads "Saropa Workspace Scheduler: {name}" so its tab and heading name the product in full.
- **Launcher card detail text is slightly larger.** The description shown in an expanded launcher card's drawer grew from `0.9em` to `0.97em` (with a touch more line spacing) so the detail reads more comfortably.
- **Expanded launcher card buttons are all blue now.** The drawer's Open, Copy path, Pin, and Schedule actions used the secondary gray style and read as flat labels rather than buttons. They now use the primary blue style, matching the head's Run/Open button, so every action looks tappable.

### Fixed

- **A watch on a project's own folder can no longer read "not alerting here".** Watches are stored globally and were listed in every window with out-of-project ones flagged as silent, which looked like broken data. The Watches view now filters to the watches that fire in the open project, and the activity-bar count is scoped the same way, so one project's pending files never show up in another's badge.
- **The launcher header's "scheduled" chip now filters to only scheduled items.** Clicking it had revealed every shortcut, because the chip was filed under the same "My shortcuts" pane as the shortcuts count, so it narrowed to the whole pane instead of the scheduled subset. The chip is now a cross-pane filter keyed on each card's schedule state, so clicking it shows only the shortcuts whose schedule is switched on.

---

## [1.5.11]

Each launcher pane now carries its own icon and shrinks to just its header when you fold it, the search box is simpler with the shortcut count tucked inside it, and cards drop the kind pill for a tooltip. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-11)

### Changed

- **Each launcher section now leads with its own icon, and collapsing a section also collapses its width.** The four panes — My shortcuts, Recipes, Watches, Project files — each carry a glyph in their header matching the section's filter chip, so a pane is identifiable at a glance even when folded. Folding a section now shrinks it to just its header instead of holding a full column, freeing the row for the sections still open.
- **The launcher search box hint now reads "Search", and the shortcut count moved inside the box as a badge.** The placeholder is the single word "Search"; the running count that sat beside the box is now a compact badge overlaid on the input's trailing edge, showing the number alone.
- **Launcher cards no longer show a kind pill; the kind is now a tooltip on the card icon.** The action kind a card used to carry as a SHELL / COMMAND / MACRO / ROUTINE pill is already conveyed by the icon, its color, and the left-border tint, so the pill was redundant. Hovering the icon now names the kind ("Shell command", "Macro", "Routine", "Editor command", "Link") and the card reads less cluttered.

### Fixed

- **The launcher header's "scheduled" count no longer overstates what is automated.** It counted every detected recipe, which made it read "17 scheduled" when those recipes were merely available and switched off. It now counts only shortcuts whose schedule is actually enabled — the same signal the scheduler and the status bar use — so a board with nothing on a schedule shows no count at all.

---

## [1.5.10]

Watch alerts now tell you how many files are new and how many changed, instead of a vague "new or changed". [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-10)

### Changed

- **Watch toasts now say whether files are new or changed, not "new or changed".** A folder or file watch that detects edits now reports them precisely: a batch of pure edits reads as "{count} changed in {label}", a batch of arrivals reads as "{count} new", and a mixed batch states both counts ("{added} new, {changed} changed"). Previously any batch containing an edit was labeled the ambiguous "new or changed", so a single modified file could not be told apart from a new one.

---

## [1.5.9]

The launcher's header counts are now click-to-filter chips, the header reads as one line, and each shortcut card leads with Run or Open depending on the file. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-9)

### Added
- **The Saropa Launcher header counts are now one-tap filters.** Each count in the header — shortcuts, scheduled, watches, project files — is a chip you can click to narrow the board to just that section; click it again to clear. The filter combines with the search box, and the active chip stays highlighted.

### Changed

- **Saropa Launcher cards now lead with the action that fits the file.** A card's blue head button leads with **Run** when the file is a script — a `.py`, `.sh`, `.ps1`, `.js` (any type with a known interpreter) or a file you gave a run command — and with **Open** when it is a plain document or data file like `.json` or `.md`, whose only sensible action is to open it. A non-file action still leads with Run. The other action, when it applies, sits in the drawer (a script offers **Open** there); the head button is icon-only in the compact grid and shows its label once you expand the card.
- **The Saropa Launcher header reads as one line and the search box is narrower.** The project name, version, and counts now sit together on a single line instead of stacking name over counts, and the search box was made narrower so the summary has room.
- **The Saropa Launcher recipes count now reflects only scheduled recipes.** The header chip previously counted every detected recipe (overstating what is automated); it now shows how many recipes you actually put on a schedule, labeled "scheduled". The Recipes pane still lists every detected recipe, and clicking the chip filters the board to it.

---

## [1.5.8]

The Project Files view now reaches into platform subfolders and groups what it finds by area. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-8)

### Added

- **Project Files now surfaces platform config and groups files by area.** Beyond the root README / changelog / manifests, the view now finds the config files that live in subfolders — the Android Gradle files (`android/settings.gradle`, `android/gradle.properties`, `android/app/build.gradle`, the top-level `build.gradle`, plus their `.kts` Kotlin-DSL spellings and the `AndroidManifest.xml`), the iOS `Podfile` and `Info.plist`, and the web `index.html` / `manifest.json` — and shows them under collapsible **Project / Android / iOS / Web** group headers. Each file still appears only when it actually exists, so a project without an `android/` folder shows no Android group. `analysis_options.yaml` and `l10n.yaml` are now recognized in the Project group.
- **The Saropa Launcher's Project files pane groups by area too.** The bottom-Panel launcher's Project files pane now mirrors the sidebar's area grouping: its cards fold under collapsible **Project / Android / iOS / Web** headers when more than one area is present, and stay one flat list otherwise. Each group folds independently and its state persists across reloads, like the My shortcuts and Recipes groups.
- **The Saropa Launcher header now shows the current project, its version, and key counts.** The wide space beside the search box is filled with the open project's name, its declared version, and a quick tally of how many shortcuts, recipes, watches, and project files the board holds. The version and counts are figured out in the background so the name shows instantly. The version is read from the project's manifest (`package.json`, `pubspec.yaml`, `Cargo.toml`, `pyproject.toml`, or the latest changelog heading).

### Changed

- **Project Files grouping only appears when it earns its place.** Files group under area headers only when more than one area has matches; a plain repo with just a README and a manifest still reads as one flat list, with no header to expand.
- **The Project Files setting is now a category map.** `saropaWorkspace.projectFiles.files` (a flat list) is replaced by `saropaWorkspace.projectFiles.groups`, a map of category name to file paths, so you can curate which files show under which area — or add your own category. Paths may be nested (for example `android/app/build.gradle`); only the file name shows in the row. A custom category you add gets a generic folder icon.
- **A file shortcut in the Saropa Launcher now leads with Open, not Run.** A document card's blue head button opens the file (its main intent); running it moves to the drawer as the secondary action. A non-file action card still leads with Run. The head button is icon-only in the compact grid and shows its Open / Run label once you expand the card.
- **The Saropa Launcher search box moved to the right of the header.** The search group now sits on the trailing edge of the header bar to make room for the new project summary on the left; it stays a compact, width-capped cluster rather than stretching across the wide Panel.

### Fixed

- **A data file no longer shows a meaningless Run button, and a script no longer hides its Run.** A `.json` config or other non-executable file in the Saropa Launcher previously offered a Run action even though running it does nothing, while a runnable script like `publish.py` led with Open instead of Run. A card now decides Run vs Open from whether the file is actually executable, so a script leads with Run and a data file is open-only.
- **A root file no longer shows its name twice in the Saropa Launcher.** A shortcut to a file at the project root (for example `CHANGELOG.md`) carries the bare filename as both its title and its path, so the card was repeating the same text on the subtitle line. The subtitle is now hidden whenever it would only echo the title, and still shows for nested paths, freshness, or a version.

---

## [1.5.7]

The launcher now shows your watches and project files too, has more breathing room, and lets you pin or schedule a recommended recipe straight from its card. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-7)

### Added

- **Watches and Project files now show in the Saropa Launcher.** The bottom-Panel launcher gains two new panes beside My shortcuts and Recipes: **Watches** (every folder/file watch, with the same eye / bell state and unseen-file count as the sidebar) and **Project files** (every surfaced README / changelog / manifest, with its version and how long ago it changed). They are searchable with everything else; opening a watch card opens what changed and clears its count, and opening a file card opens the file.
- **Pin and Schedule buttons on recipe cards.** A detected recipe's expanded card (and its right-click menu) now offers **Pin** — adopt it into My shortcuts — and **Schedule** — adopt it and open the schedule editor on the new shortcut, pre-filled from the recipe's own time when it carries one (for example a "daily 09:00" recommendation), so keeping or automating a recommendation takes one step instead of hunting for the action.
- **Collapsible launcher sections.** Each major section in the launcher — My shortcuts, Recipes, Watches, and Project files — now has a clickable heading that folds the whole section away, so you can keep only the sections you are using on screen. The fold state persists across reloads, the panes still reflow side by side or stacked as the Panel resizes, and a search reveals matches inside a folded section.
- **Copy path button on file cards.** Any file-backed card's expanded drawer — a file shortcut, a file recipe, or a Project files entry — now has a **Copy path** button that copies the file's full path to the clipboard and confirms with a message naming the file, so you can grab a file's location without opening it.

### Changed

- **More space around launcher cards and group headings.** The card grid has a larger gap, cards carry more vertical padding, and each group heading has more room above and around it so the board no longer reads as one dense block.
- **Wider launcher cards.** Each card is about 30% wider so longer names and paths fit on one line before clipping.
- **Launcher card menus no longer offer Copy as Saropa Link.** The right-click menu on a launcher card drops the rarely used share-link action, leaving the focused run/open/configure actions. The action still exists on the Shortcuts sidebar, and shared links still import.

### Fixed

- **Watches no longer alert in every open project.** A folder/file watch is stored once and shared across windows, so a watch set up in one project (for example the "watch this project's `bugs` folder" offer) used to pop its alerts in every other project you had open. A watch now alerts only in the project it belongs to: the project it was created in, plus any you explicitly opt in. Each watch row in the Watches view shows whether it alerts in the current project, with **Alert in this project** / **Stop alerting in this project** actions (also on its right-click menu and in Manage Folder Watches) to turn it on or off per project.
- **Folder-watch confirmations now clear themselves.** The "Watching `bugs` for new and changed files" message (and the matching added / removed / no-watches confirmations) used to linger on screen until dismissed by hand. These one-time acknowledgments now disappear on their own a few seconds after they appear. The "files changed — Open" alert is unchanged: it carries an action and stays until you act on it.
- **No redundant `cd` when a terminal run stays in the same folder.** A terminal shortcut used to send a `cd` to its working directory before every run. The shared terminal now opens already rooted in that folder, and consecutive runs that share a working directory skip the `cd` entirely — so running several scripts from the same project root no longer clutters the terminal with repeated directory changes.

---

## [1.5.6]

The expanded launcher card is tidier: one Run button instead of two, its Open/Run buttons right-aligned, and a little more breathing room. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-6)

### Changed

- **Expanded launcher cards no longer show a duplicate Run button.** When a card is expanded, the compact play button in the card head is hidden so the only Run is the full labeled button in the drawer.
- **Expanded-card Open/Run buttons are right-aligned** at the card's trailing edge, with slightly more vertical space around the drawer so the actions are easier to hit.
- **Expanding a card no longer stretches its neighbors.** Cards in a row now keep their natural height, so opening one card's drawer grows only that card instead of stretching every card beside it.
- **Launcher cards have more horizontal padding** so the content sits less cramped against the edges.
- **The launcher search bar no longer stretches across the whole panel** — it is capped to a compact width on the leading edge.
- **Launcher cards are indented under their group heading** so the group-to-cards hierarchy reads at a glance.

---

## [1.5.5]

The kind labels on launcher cards (SHELL, MACRO, COMMAND, ROUTINE) are now a calm gray pill instead of a colored one, so the board reads less busy. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-5)

### Changed

- **Launcher kind pills are now neutral gray, not colored.** The SHELL / MACRO / COMMAND / ROUTINE label on each launcher card no longer borrows the card's accent color; it renders in a muted gray. The card still signals its kind through the colored left stripe and icon, so the board stays scannable without the pills adding a second layer of color.

---

## [1.5.4]

The bottom-panel launcher is now a color, two-pane board — your shortcuts on one side, recipes on the other — with collapsible groups, click-to-expand cards, and a right-click menu; and the side bar marks the shortcuts behind the icon count so you can see which ones you haven't used yet. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-4)

### Added

- **The Saropa Launcher is now a two-pane board with color, icons, and a right-click menu.** The bottom-panel launcher now splits into **My shortcuts** on the left and **Recipes** on the right, sitting side by side when the panel is wide and stacking when it is narrow, so your own entries are never mixed in with the detected ones. Every card now carries a colored icon matching its file type or action — the same glyphs the side bar uses — with a tinted accent stripe, so the board reads at a glance. Each group header is collapsible (its folded state is remembered), shows its own icon and a count, and searching reveals matches even inside a folded group. Click a card to expand it in place for the full name, full path, and description, with Open and Run buttons; the ▶ button still runs in one click. Right-click any card for a menu that mirrors the side bar — Run, Configure Run, Schedule, Customize, file actions, Copy as Saropa Link, Rename, Remove (and Add to Shortcuts on a recipe).
- **See which shortcuts the activity-bar count points at.** The number on the Saropa Workspace side-bar icon counts shortcuts you've added but never opened or run. Those rows now carry a leading dot (●) in the side bar, so the count is no longer a mystery — you can see exactly which shortcuts it refers to. Open, run, or peek a shortcut and its dot clears and the count drops together. Hover a marked row for a one-line explanation of what clears it.

### Fixed

- **Run as administrator now actually opens the elevated window on Windows.** Running a shortcut in a new external window with administrator privileges showed the "Launched … (approve the elevation prompt)" message but no UAC prompt and no window ever appeared. The launcher was starting PowerShell detached, which stripped the desktop the Windows UAC consent needs, so the elevation was dropped silently. Elevated launches now keep that desktop and the administrator window opens as expected.

---

## [1.5.3]

Pinned scripts now run through the right interpreter on Windows instead of opening in the editor, and your shortcuts now have a home in the bottom panel with a search box. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-3)

### Added

- **Saropa Launcher — reach your shortcuts from the bottom panel, with a search box.** A new **Saropa Launcher** tab sits in the bottom panel beside Terminal and Output, so you can find and run any shortcut without opening the Saropa icon in the side bar. It shows the same shortcuts as the sidebar plus the detected recipes, laid out as a grid that uses the panel's width — more columns when the panel is wide, fewer when it is narrow — instead of one tall column. Type in the always-visible search box to filter shortcuts and recipes live; empty groups stay hidden. Click a file shortcut to open it, an action to run it, or the ▶ button to run any of them. The sidebar Shortcuts view is unchanged — this is a second way in, not a replacement.
- **Run With… — choose an interpreter from what is actually installed.** Right-click a script shortcut and pick **Run With…** to see the runtimes detected on this machine for that file type — the `py` launcher, versioned Python installs found even when they are not on `PATH` (e.g. `D:\Tools\Python\Python314\python.exe`), `node`, `pwsh`, and more — each showing its resolved path. Pick one (or **Browse…** for an executable) and the shortcut runs with it and remembers the choice. The same choices appear as one-click chips in **Configure Run**, where the command box now also shows what an empty prefix resolves to, so "default" is never a mystery. No settings JSON required.
- **A new Customize screen sets a shortcut's name, icon, color, and tags in one place.** Right-click a shortcut and choose **Customize...** to open a single screen with the name field, a searchable grid of hundreds of icons shown as real glyphs, real color swatches you can actually see, and a tag editor — with a live preview of how the row will look. The old step-by-step pickers (**Set Icon & Color...**, **Rename**, tagging) are still there for quick keyboard edits.
- **Color swatches now show their real color.** The color list used to show the same gray dot for every choice because a menu row can't paint a color; the new Customize screen shows each color as an actual swatch, tuned to the current theme, so you pick by sight.
- **Hundreds more icons, with real search.** The Customize screen offers the full icon set grouped into categories (files, source control, run and debug, devices, people, and more), and you can type to filter by name or keyword to find the right glyph fast.
- **Configure Run is now a single form with every option on one screen.** Right-click a shortcut and choose **Configure Run...** to set the command prefix, arguments, working directory, environment variables, where it runs, output extraction, dependency, audio cues, run-on-save, overlapping runs, and the cross-process lock — all visible and editable at once, with a live preview of the exact command that will run. The old step-by-step menu is still there as **Configure Run (Quick)...** for a fast keyboard-only edit.
- **Run as administrator is now easy to find.** The administrator toggle used to appear only after you set the run location to a new external window, so "run this elevated" was hard to discover. In the new form the toggle is always shown — disabled, with a one-line note telling you to set **Run in** to a new external window first — so you can see the option exists and what it needs.

### Fixed

- **A pinned shebang script (e.g. a `#!/usr/bin/env python3` file) now runs through its interpreter on Windows instead of being opened by its file association.** Windows has no shebang honoring, so a "run directly" pin handed the bare script path to the shell, which opened the `.py` rather than executing it. The runner now resolves a real interpreter on Windows — the configured default for the file type (`python` for `.py`), falling back to the script's own shebang — while Unix keeps running such scripts directly via the shebang. To pin a specific runtime, set its extension in **Interpreter defaults** to an absolute path, e.g. `".py": "D:/Tools/Python/Python314/python.exe"`.

---

## [1.5.2]

Tell Saropa to keep an eye on a folder or a file and get a heads-up the moment something new lands — even files written while the window was closed. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-2)

### Added

- **Watch a folder for new files, or a file for changes — and hear about it on startup, not just live.** Right-click a folder in the Explorer and choose **Watch Folder for New Files...** (or a file → **Watch File for Changes...**), or run either from the command palette. You pick whether to be told about only new files or new-and-changed files, and can narrow a folder watch to a glob (e.g. `*.md`). Saropa remembers the folder's file list between sessions, so the next time you open the window it tells you about anything written while you were away — for example, a new bug report dropped into `bugs/` by another tool or teammate. A toast names the new files and offers to open the first one. Manage, pause, or remove your watches from **Manage Folder Watches...**.
- **A Watches view with a new-files counter on the sidebar.** Your watches now appear in a **Watches** section in the Saropa Workspace sidebar, each row showing how many new or changed files have landed since you last looked, with the running total as a badge on the activity-bar icon. Click a watch to open what changed and clear its count — the badge updates to match. Enable, disable, or remove a watch right from its row.
- **Saropa offers to watch your `bugs/` folder.** When a project has a `bugs/` folder, Saropa offers once to watch it for new files, so a new report dropped in by a tool or teammate shows up without you setting the watch up by hand. Dismiss it and it won't ask again; add it later from the Watches view if you change your mind.
- **Pick from 20 named icon colors instead of 7.** When you set a shortcut's or group's icon with **Set Icon & Color...**, the color list now offers a full spectrum — Red, Coral, Orange, Amber, Gold, Lime, Chartreuse, Green, Emerald, Teal, Cyan, Blue, Indigo, Violet, Purple, Magenta, Pink, Brown, Slate, and Gray, spread evenly around the color wheel so adjacent swatches stay easy to tell apart. Each color is tuned for light, dark, and high-contrast themes, so the tint you pick looks right whichever theme you use. Shortcuts you colored before this update keep their existing tint.
- **File shortcuts now show a colored, type-aware icon at a glance.** A `.yaml`, `.json`, `.py`, `.dart`, `.ts`, `.md`, `.sql`, shell script, image, lockfile, and many more common file types each get their own glyph and tint, so a list of shortcuts reads by file type instead of every row showing the same generic pin. A type the map doesn't cover keeps the plain shortcut glyph, and any icon you set yourself always wins.
- **Set a group's icon and color.** Right-click any group you made and choose **Set Group Icon & Color...** to give it the same icon-and-tint picker shortcuts already have, so you can tell your folders apart at a glance.
- **A "Recommended" shelf at the top of the Recipes view.** A collapsed-by-default section highlights the handful of recipes most worth adopting for this project — led by the scheduled rituals (dawn lint sweep, dependency freshness, standup digest, and the like) that otherwise sit switched off and undiscovered. It's a quiet shelf you open when curious; nothing pops up.
- **Turn a scheduled ritual on in one click from the Recommended shelf.** Each recommended scheduled ritual now has an inline check button: one click both adopts it and switches its schedule on, with a single toast confirming what you turned on and when — for example, "Dawn lint sweep enabled — runs daily at 05:00." No more two-step promote-then-enable.
- **A one-time "start here" hint on the Recommended shelf.** The first time you open the Recommended group you'll see a quiet welcome row — "New here? These are worth turning on." — that points at the rituals worth enabling. It disappears for good once you've opened the shelf or adopted anything, and it's a tree row, never a popup.
- **The Recommended shelf demotes recipes you already use.** Once you've run a featured recipe, it steps aside so the shelf keeps surfacing what you haven't tried yet. Disabled scheduled rituals stay put until you actually switch their schedule on — running one by hand doesn't count as turning it on.
- **Show the full menu on the Recommended shelf (opt-in).** A new setting, **Recommend: Aggressive**, lifts the eight-row cap and features every disabled ritual plus every recipe you haven't adopted yet, for when you want the whole list rather than the short highlight. Off by default.
- **The "Flutter dance" recipe, plus a Flutter section.** Flutter projects get a one-click **Flutter dance** that runs `flutter clean` then `flutter pub get`, stopping if a step fails — the standard cure for stale build output and dependency drift. It and the other flutter commands (run, analyze, build, clean, upgrade) now cluster under a **Flutter** subfolder in Build & Run.
- **Promoting a recipe files it into a folder of the same name.** Turn a detected recipe into an editable shortcut and it lands in a group named after where it came from — a GitHub recipe in a "GitHub" group, a Flutter recipe in a "Flutter" group — created for you if it doesn't exist yet, instead of loose at the top of the list.
- **The shortcut right-click menu is grouped into submenus instead of one long list.** A shortcut's context menu was a single flyout of around 35 items; the run actions (Open, Run, Run with Last Parameters, Stop) stay at the top, and the rest now fold into four labeled submenus — **Output & Logs** (Peek, Show Output, Toggle Log Follow, Diff, Simulate), **Configure & Schedule** (Configure Run, Schedule, Triggers, watch-on-change, Pause), **Appearance & Tags** (Set Icon & Color, Live Metric, Tag, branch link, Expiry, Mask), and **File Actions** (New File, Duplicate, Rename on Disk, Copy To, Lock, Delete). Every action is still one hover away, and the menu reads top-to-bottom at a glance.
- **Project Shortcuts starts with ready-made groups, and new files sort themselves in.** Project Shortcuts now shows seven built-in groups — **Build**, **Run**, **Deploy**, **Test**, **Docs**, **Data**, and **Code** — each with its own colored icon, shown even while empty so you have somewhere to drop things from the start. When you add a file, Saropa files it into the matching group by its name and type: a `publish` script lands in **Deploy**, a `.test.ts` in **Test**, a `.md` in **Docs**, a `.csv` or `.json` in **Data**, a `.ts` or `.dart` in **Code**, and so on — a name like "publish" wins over the file type, and a file that fits nothing stays at the top level. The "Added" toast names the group it went to. These groups aren't written into your shared config file, so they don't clutter the repo, and you can still drag shortcuts between them. Turn the whole thing off with the **Default Groups: Enabled** setting.
- **Promoting or scheduling a recipe drops it into the right default group.** When you promote a recipe — or turn a scheduled ritual on — it now lands in its built-in group rather than a folder named after where it came from: the test recipe in **Test**, a build task in **Build**, a deploy step in **Deploy**, the docs opener in **Docs**. Recipes without a home group still file into a folder named after their section as before.

### Fixed

- **The trophy icon now shows in the icon picker.** It previously rendered as a blank entry because the underlying glyph name wasn't a real product icon; the achievement glyph it was meant to be now appears, and typing "trophy", "award", or "achievement" finds it.

---

## [1.5.1]

Say goodbye to "pins" and hello to "shortcuts" alongside a massive, beautifully visual upgrade to how you schedule and plan your workflows. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-1)

### Added

- **Set a shortcut's schedule in one form instead of a one-field-at-a-time menu.** **Configure Schedule...** now opens a single screen — daily time, days of the week, repeat interval, an advanced cron field with one-click presets, run-on-open, and enabled — all visible at once with inline descriptions and a live **Next run** preview that updates as you change fields. Setting a time turns the schedule on automatically, and the time and interval you used are remembered as the starting point for the next shortcut you schedule. The previous keyboard-only menu stays available as **Configure Schedule (Quick)...**.
- **See how a shortcut's schedule fits your day.** The schedule form has an **Around your schedule** section: a 24-hour timeline that plots this shortcut's daily time against every other scheduled shortcut, so clustering and quiet stretches are visible at a glance. It warns when another shortcut runs in the **same minute**, naming which ones, and calls out the **largest free stretch** of the day. The marker slides live as you change the time.

### Changed

- **Pins are now called Shortcuts.** Everything that was a "pin" is now a **shortcut**: the view is **Shortcuts**, the groups are **Project Shortcuts** and **Global Shortcuts**, a collection is a **Shortcut Set**, and the commands read **Add Active File as Shortcut**, **Remove**, **Run Shortcut...**, **Promote to Shortcut**, and so on. Only the wording changed — your existing shortcuts, shortcut sets, keybindings, and shared links all keep working exactly as before. (VS Code's own "pinned tab" feature still uses its own name; the suggestion to add a long-pinned tab now offers to add it to your Saropa **shortcuts**.)
- **The Recent list now includes files you open, not just shortcuts you run.** A saved file you open — by clicking its shortcut, or by any other means (Ctrl+P, the Explorer, switching tabs) — or close now appears in the **Recent** group in the Shortcuts view, tagged *(opened)*. Opening a file is not counted as a run, so it never changes a shortcut's run count or the most-run analytics. Focusing or closing a saved file also clears it from the activity-bar badge that counts unopen shortcuts.
- **The planner screen now carries the Saropa name.** The Schedule & Workflow Planner panel's tab and heading now read **Saropa Schedule & Workflow Planner**, matching the Saropa Dashboard, so every full-screen surface is branded consistently.
- **Click a scheduled item in the planner to see its details.** Clicking a block in the Week view (or a marker in the Day view) now highlights it and opens its details — schedule, triggers, and the Run / Open / Schedule / Triggers actions — in the right-side inspector panel. The selected item is outlined so you can tell which one the inspector describes.
- **Choose compact or comfortable row height in the planner.** A new **Compact / Comfortable** toggle in the planner toolbar switches the Day and Week time grids between the dense overview and a roomier layout with double the per-hour height. Your choice is remembered for the panel.
- **The planner's Workflow tab no longer scrolls forever.** Shortcuts that aren't part of a chain or event link now live in a compact, collapsible **Unlinked shortcuts** shelf below the canvas, so the canvas shows only the shortcuts that are actually wired together. Drag a shortcut from the shelf onto a step to run it after that step. Includes an **Auto-arrange** button to lay the chains into tidy columns, an **Add link** button for a searchable shortcut-to-shortcut link builder, and a text filter box for shelves with more than a dozen unlinked shortcuts.
- **A selected item's details now open in their own panel on the right.** Clicking an item in the planner opens its details in a dockable inspector column on the right side — like the Workflow toolbox — instead of a strip below the grid that scrolled out of sight. The panel stays in view as you scroll the Day/Week grid.
- **The planner's side columns are now resizable.** Drag the edge of the right-side detail inspector, or the right edge of the Workflow toolbox, to set its width — each remembers its size for the panel.
- **The planner inspector now explains what a recipe does.** Selecting a scheduled recipe — like **Workspace bloat scan** — shows an info note describing what it does and what it was detected from, so a seeded or paused item explains itself in place.
- **Pause or resume a schedule straight from the planner inspector.** When the inspector shows a scheduled shortcut as *(paused)*, it has a **Resume** button (and a **Pause** button when active) beside Run / Open / Schedule / Triggers. The action names the shortcut in a confirmation toast.
- **The Shortcuts title `···` menu is now flyout submenus instead of one long list.** The overflow menu that used to drop a single scroll of ~30 items now opens six cohesive flyouts — **Add to Shortcuts**, **Editor Layout & Focus**, **Import & Suggest**, **Shortcut Sets**, **Run & Diagnostics**, and **Workspace & Schedule** — so each action is one hover away in a labeled group.
- **Search for shortcuts by icon synonym.** Each icon now carries a keyword list (shown beside its name and matched on as you type), so an alternate word finds it even when you don't know the exact name — "settings" or "cog" surfaces the gear, "octocat" surfaces GitHub, "deploy" or "launch" surfaces the rocket.

### Fixed

- **The Schedule, Triggers, and Boot Sequence menus no longer jump back to the top after every change.** Each menu now keeps your place on the row you just changed and stays open when focus shifts, so building up a schedule is a steady sequence ending at **Save changes** rather than a list that resets under you.
- **Setting a time on a schedule now turns it on automatically.** Giving a shortcut a daily time, an interval, a cron, or run-on-workspace-open now flips **Enabled** on for you. Switching **Enabled** off yourself still sticks: a deliberate "keep this schedule but pause it" is respected.
- **The Shortcuts toolbar's Run Shortcut button no longer looks like "run all".** The **Run Shortcut...** action in the Shortcuts view title bar now uses the single play triangle instead of the double-arrow icon, matching the per-shortcut inline run button since it runs one shortcut you pick.

---

## [1.5.0]

Running shortcuts gets smarter and friendlier: drop a file straight onto a script to run it on that file, peek and simulate a run before you commit, diff a task's last two runs, auto-copy a value out of noisy output, and one-click the fix a failed run suggested. Plus a throwaway scratchpad, saved editor layouts, `.env` profile switching, shell-history shortcut suggestions, optional audio cues, and a reusable Preview tab — alongside a grouped, searchable icon picker, a cleaner administrator flow, and pop-out window fixes. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-5-0)

### Added

- **Run a shortcut automatically when another file changes.** Right-click a script shortcut and choose **Run This Shortcut When a File Changes** to link it to one or more files or glob patterns — pick a specific file, or type a pattern like `**/*.graphql` or `src/**`. From then on, saving any matching file runs that shortcut in the background, so editing `schema.graphql` can regenerate your types without you remembering to run the script. This is the cross-file companion to the existing **Run on save** toggle (which runs a shortcut when its *own* file is saved): here the shortcut and the watched file are different. A rapid save burst runs the shortcut at most once per short cooldown, and the run is forced to the background so it never steals your terminal; the output channel logs which file triggered it.
- **Mask a sensitive shortcut so it can't flash on a shared screen.** Right-click a file shortcut and choose **Mask / Reveal Shortcut (Screen-Share Guard)** to hide it: in the Shortcuts view it shows a generic **Protected file** label and a lock icon instead of its name, and its real path is kept out of the row and the hover tooltip — so a saved `.env.production` reveals nothing while you're presenting or on a call. Opening a masked shortcut first asks **Reveal `.env.production`?** in a confirm dialog, so a stray click can't instantly display the file; choosing the same menu item again reveals the shortcut permanently. This guards the open and hides the name — it does not blur the contents of a file you've already opened (no editor API can redact open text), so for true secrecy keep the file encrypted or removed.
- **Let your shortcut set follow the git branch you're on.** Turn on `saropaWorkspace.branchAware.enabled`, then choose **Link Current Branch to Shortcut Set...** to bind the branch you're on to a shortcut set. From then on, checking out that branch switches the Shortcuts view to its set automatically — your release branch shows your release shortcuts, a feature branch shows that feature's working files — with a toast naming the set and branch. You can also designate one shortcut to run on the switch (e.g. refresh dependencies), which runs through the normal runner so its output is visible. **Unlink Current Branch from Shortcut Set** removes the binding. Off by default, and inert outside a git repository, so single-set and non-git workspaces are unchanged. Bindings are kept per-workspace on your machine.
- **Drop a file onto a script shortcut to run it on that file.** Drag a file from the Explorer and drop it onto a runnable shortcut (say `process_image.py`) to run the script against that file. The dropped path is available as a new `$droppedFile` token you can place anywhere in the shortcut's command or arguments; if the shortcut doesn't use the token, the path is appended as the final argument, so a plain script just receives the file. The shortcut's saved configuration is unchanged — the file applies to that one run.
- **One-click the fix your failed run suggested.** When a background run fails and its output names a fix command — `Run \`npm install lodash\` to fix`, a bare `pip install …`, `yarn add …` — the failure toast now offers a **Run: …** button that executes that exact command in the integrated terminal, so you don't have to select, copy, and paste it. The button always shows the full command, so you run it knowingly; if no recognized suggestion is found, the toast is unchanged.
- **Pull one value out of a noisy run into your clipboard.** In **Configure Run** there's a new **Extract from output** field: give it a regular expression (e.g. `Live at: (https://\S+)`) and when the shortcut finishes a background run, Saropa Workspace copies the first capture group — the deploy URL, a generated id — straight to your clipboard with a toast, instead of making you hunt for it in hundreds of log lines. Applies to background runs; an invalid pattern or no match is noted in the output channel and otherwise ignored.
- **Diff a shortcut's last two background runs.** Re-running a failing background task and not sure whether the error is the same one or a new one? Right-click the shortcut and choose **Diff Last Two Runs** to open a native side-by-side diff of the previous run's output against the latest, so the lines that changed stand out. Outputs are kept in memory for the current session only.
- **Share a shortcut as a one-click link.** Right-click a shortcut and choose **Copy as Saropa Link** to put a `vscode://` import link on your clipboard, carrying that shortcut's exact configuration (command, arguments, environment, macro steps, icon). Paste it in chat; when a teammate clicks it, VS Code asks to import — showing what the shortcut does first — and adds it. Importing never runs the shortcut, so a shared command is always a visible, deliberate choice.
- **Parameterized shortcuts remember your last answer.** A shortcut that asks for a value at run time (`${prompt:Environment}` or `${pick:dev,staging,prod}`) now defaults to whatever you chose last — the input box is pre-filled, and the picker highlights your previous choice — so re-running with the same value is a single Enter. A new **Run with Last Parameters** action on the shortcut's menu skips the questions entirely and runs with the remembered values (asking only for any parameter you have never answered). Remembered values are kept on your machine, per workspace, and are dropped when the shortcut is removed.
- **Peek a saved file without leaving your editor.** Right-click a file shortcut and choose **Peek** to float its contents in an inline overlay over your current editor, anchored at the cursor — no new tab, no focus stolen. Press Escape to dismiss it and keep typing. Useful for glancing at a constant or a type definition in another file while you stay in the one you're editing. With the Shortcuts view focused, **Alt+P** peeks the selected shortcut (rebindable in Keyboard Shortcuts).
- **Simulate Run — audit exactly what a shortcut will do before you run it.** Right-click any shortcut and choose **Simulate Run** to open a read-only preview of the exact command line, working directory, run location, and environment variables a real run would use — with `$workspaceRoot`/`$file` tokens already resolved and any `${prompt:…}`/`${pick:…}` questions answered virtually. Nothing is executed, so you can safely inspect a shared macro or a complex run config before double-clicking it. Recipes (open-a-URL, run-a-command, multi-step macros) show what each step would do.
- **Hear when a run starts and how it ended — audio cues.** Turn on `saropaWorkspace.sound.enabled` to play a short cue when a shortcut run starts, and a distinct success or failure tone when it finishes — so a long build or an unattended job announces its outcome without you watching the output channel. Off by default; the cue is additive to the on-screen toast, and it uses your operating system's own built-in sounds (so it follows the OS volume and mute, with no bundled audio and no extra permissions). Per-event toggles (`onStart` / `onSuccess` / `onFailure`) choose which moments chime, and each shortcut's **Configure Run** has an **Audio cues** field to force the cues on for one job or silence a chatty one. Background and report runs report a real outcome; terminal and external-window runs can't be tracked to an exit, so they cue only on start. (Haptics have no VS Code extension API and are deferred — audio ships first.)
- **Open a throwaway scratchpad that never dirties git.** A new **New Scratchpad** action (Shortcuts title menu `···`, or the command palette) opens a fresh in-memory buffer in the format you pick (Markdown, JSON, SQL, JavaScript, or plain text) — the clean place to format a snippet or test a query instead of creating `temp.json` / `scratch.md` in the repo root. It lives only while VS Code is open, never touches disk, and never shows in `git status` unless you deliberately save it somewhere.
- **Save and restore an editor layout in one click.** Arrange your editors the way a feature needs them — `Hero.tsx` left, `hero.module.css` right, `types.ts` in a third column — then **Save Editor Layout** (Shortcuts title menu `···`, or the command palette) names that grid. **Restore Editor Layout** recreates the columns and reopens every file in its place, so setting up a feature's working set is one pick instead of six drags. Layouts are remembered across workspaces; saving under an existing name updates it; a file that has since moved or been deleted is skipped and counted in the restore message, never blocking the rest.
- **Turn the commands you keep retyping into shortcuts — from your shell history.** A new **Suggest Shortcuts from Shell History** action (Shortcuts title menu `···`, or the command palette) scans your local shell history (PowerShell PSReadLine, bash, zsh), finds the complex one-liners you've typed at least three times — the `docker exec`, `psql`, `ssh`, `curl` invocations you retype — and offers them in a multi-select list with how often each appeared. Pick the ones you want and they're saved as global shell shortcuts, double-click to run. The scan is read-only and entirely on this machine — your history is never modified and never transmitted — and nothing is added or run until you choose it.
- **Switch your active `.env` between profiles in two clicks.** If your project keeps `.env.staging`, `.env.prod`, `.env.local`, the new **Switch .env Profile** action (Shortcuts title menu `···`, or the command palette) lists them — marking which one is active now — and copies the one you pick over `.env`. If your current `.env` has hand edits that match no profile, it asks first and backs the file up to `.env.bak` before overwriting, so manual changes are never lost. Switching between recognized profiles needs no backup (the previous environment still lives in its own file). After the swap it reminds you to restart your dev server to apply the new values.
- **Open shortcuts in a reusable Preview tab.** Turn on `saropaWorkspace.previewMode.enabled` and a single click on a saved file opens it in a transient Preview tab (italic title), just like the native Explorer — clicking another shortcut reuses the same tab instead of opening a new one, so clicking through a group of reference files (config variants, log files) no longer floods the editor with tabs. Editing the file promotes the tab to permanent automatically; double-clicking a non-runnable shortcut promotes it too. Off by default, so existing shortcuts keep opening as permanent tabs.
- **Importing favorites now keeps your groups.** When you import from the kdcro101 "Favorites" extension, each of its folders/groups becomes a matching shortcut group and its files are filed inside it, instead of the group being dropped — so your organization survives the move. Re-running the import never creates a duplicate group or shortcut (groups are reused by name), and a folder favorite that has no shortcut equivalent is reported in the output channel rather than silently skipped.
- **The "import your old favorites" offer now appears when a favorites file shows up later.** The one-time prompt to import from another favorites extension previously only checked at startup; it now also appears if a `.favorites.json`, an oleg-shilo list, a Bookmarks file, or a recognized favorites setting is added or changes while you're working — for instance after you install another favorites extension, or pull a teammate's file. It still asks at most once per workspace until you import or dismiss it.
- **Importing from the Favorites Panel extension now also reads its custom file.** If you keep your Favorites Panel items in a separate JSON file via its `favoritesPanel.configPath` or `favoritesPanel.configPathForWorkspace` setting, those items are now imported alongside the in-settings ones, with the same mapping (open-file, run, open-URL, command, and macro sequences). Both file layouts are understood — the newer top-level list and the older `{ "favoritesPanel.commands": [...] }` wrapper — and an item that already exists is never duplicated.

### Changed

- **The Saropa Suite shortcuts now group by tool.** When a project is wired to more than one sibling Saropa tool, the detected shortcuts under **Saropa Suite** are now filed into a subfolder per tool — **Saropa Lints**, **Drift Advisor**, **Log Capture** — instead of sitting in one long flat list. A subfolder appears only for a tool that's actually present, and the one-click **Boot the Saropa suite** macro stays at the top of the Saropa Suite group. A single-tool project looks the same as before.

- **The shortcut right-click menu is regrouped into clear sections.** A shortcut's context menu is now organized into labeled blocks separated by dividers — **run** actions (Open, Run, Run with last parameters, Stop, Peek, Simulate, Show Output, Diff), **configure** actions (Configure Run / Schedule / Triggers, Pause, Appearance, metric, tail, tag, branch link, expiry), **edit** (Rename, Promote, New Routine, Use as Template, Workspace Shortcut), **file** operations (New / Duplicate / Rename / Copy / Lock / Delete), **copy** (Copy Path, Copy as Saropa Link), and **annotate** (Add Comment / Separator) — so related actions sit together instead of in one long list.
- **Turning on administrator privileges is now a single flow.** Choosing the external window now immediately asks whether to run as administrator, instead of returning to the settings menu where the toggle only appears after the fact. The toggle still lives on the settings menu, so it remains adjustable later.
- **Choosing a shortcut's icon is now one grouped, searchable list with many more icons.** The icon picker replaces the old flat list with scannable categories — Files & code, Run & build, Source control & cloud, Data & terminal, Status & alerts, Shapes & color, and Objects & places — and you can type the icon name to filter instead of scrolling.

### Fixed

- **Running a script as administrator now opens the elevated window.** Previously, choosing the external window with **Administrator privileges** did nothing — no UAC prompt and no window — because the launcher was started in a mode that silently canceled the elevation request. The elevated window now opens (with the usual Windows UAC prompt).
- **The run-settings editor no longer discards your edits on a misclick.** The settings menu and every step within it now stay open when you click elsewhere, so an accidental click outside the picker no longer closes the editor and loses everything. Only pressing Escape cancels.

### Internal

- Centralized the Shortcuts tree's row glyphs and tints in one token module (`views/pinRowTokens.ts`). The row builder previously decided every codicon and theme color inline in a long priority chain; that decision now lives behind `resolvePinRowIcon`, which owns the state priority while named branches own each glyph/tint, with a legend of what each reads as. Pure extraction — byte-for-byte the prior behavior, no visual change — so a future row state has one place to add its glyph. No user-facing change.
- Automated version numbering in the release script (`scripts/publish.py`). A full publish now resolves the version itself: it offers a default (a patch bump when the changelog has an `[Unreleased]` section, otherwise the current `package.json` value, and never below a version already written ahead by hand), prompts with an editable timeout, writes `package.json`, renames `## [Unreleased]` to the cut version, reconciles the two, and bumps past any git tag already on the remote so a release can't collide with a published one. It refuses to run while any `## [x.y.z]` section is an empty stub. Publish tooling only. No action required.
- Added a read-only pre-publish audit to the release script (`--mode audit`, and a gate at the start of every build mode). It verifies version/changelog agreement, no empty changelog sections, the cut version's Overview intro and its `[log]` link, that every `%key%` in `package.json` resolves in `package.nls.json`, that every `l10n('key')` in `src/` resolves in `locales/en.json`, and that no AI-authorship attribution footer leaked into a tracked file. A full publish aborts on a blocking finding. Publish tooling only. No action required.
- Modularized the largest source files into cohesive sibling modules. The shortcut runner, shortcut command registrations, run-parameters editor, favorites importers, recipe detectors, the dashboard and planner webview assets, the tree-row builder, and the activation wiring were each split along their natural seams into focused modules, with every public export preserved so dependents are unchanged. Pure structural reorganization — byte-for-byte the prior behavior, verified by a full type-check, the bundle build, and the unit suite. No user-facing change. A second pass split the Shortcuts tree provider (drag-and-drop controller and row builders extracted), the shortcut command registrations (per-shortcut config and management registrars), the action runner (the routine engine), and the activation entry (view, engine, and watcher wiring), each kept under the size cap with public exports preserved. A third pass split the shortcut store — the largest file — into a linear class chain (base persistence and accessors, then recipe/auto-shortcut detection, refresh, core mutation, field-update toggles, shortcut sets, and the concrete group layer), turning private members protected with method bodies unchanged, so no file now exceeds the size cap and the public `PinStore` API is identical.
- Hardened the release script's publish flow. Missing `VSCE_PAT` / `OVSX_PAT` tokens are now prompted for with platform-specific instructions for setting them permanently; after publishing it polls the Marketplace and Open VSX until both serve the new version (so a `vsce` exit of 0 that never propagated is caught); stale `.vsix` files are removed before packaging and the packaged filename is checked against the intended version; and new `ci-fallback` (manual release playbook) and `--quiet` options were added alongside colored output, a timing summary, and a `tsc --noEmit` type-check gate. Publish tooling only. No action required.
- Added Node-runner unit tests for the recipe-detector modules: the on-demand catalog, the ecosystem probes, the run-target block, the git-metadata reader, the scheduled-ritual detector, the routine composer, and the hygiene/process recipe builders. Each runs under `node --test` against the vscode stub with a temp-dir filesystem, covering the per-ecosystem branches, the git-remote gate, group routing, and the "scheduled rituals seed disabled" safety invariant. Tests only. No user-facing change.
- Broadened unit-test coverage across the model, import, exec, command, and i18n layers. New `node --test` files exercise the shortcut model helpers (`pinKind`, annotation detection, the empty-project-file factory and version constants), the shortcut-store internals split out of the monolith (base persistence/accessors, refresh, the mutation core and field toggles, and the shared helpers), the project-file relative-time formatter, the tapped-shortcuts recency tracker, the favorites importers (Oleg Shilo, settings, and sibling formats), the share-link encode/decode round-trip, the scheduler's run-on-startup skip/advance paths, several run-configuration command helpers, the metric setter, the tag mutator, and the `l10n` key lookup with `{token}` interpolation and missing-key fallback. Each covers the module's distinct branches and edge cases against the vscode stub, with host-dependent paths (tree items, webviews, terminals, file-system watchers) left out where the stub does not model them. Tests only. No user-facing change.


---

## [1.4.0]

See what's eating your machine and what your project is hiding: a three-tab Saropa Dashboard (processes, analytics, trends), a live toolchain monitor, workspace-bloat and empty/oversized hygiene scans, and richer scheduled reports — Sunrise project stats by language and the Saropa Lints Code Health score one click away. Boot the whole Saropa suite in one action, surface your active AI threads, and free a port wedged by a crashed dev server without leaving the editor. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-4-0)

### Added

- **The process monitor is now a three-tab Saropa Dashboard — Processes, Analytics, Trends.** **Open Saropa Dashboard** (command palette) opens one webview with three tabs sharing a single strict, local-only frame (no network, no external scripts). **Processes** is the live toolchain monitor unchanged — per-tool CPU bars, a load sparkline, and a confirm-gated **End task** that names the exact PID and refuses OS/container processes. **Analytics** shows your on-device run history — most-run shortcuts, totals, this session's success/failure results, and recent runs — with a one-click **Open as Markdown preview** fallback. **Trends** charts toolchain CPU over time (a line per tool) and tech-debt markers over time from the harvest reports, and lists every dated scheduled report (lint, tests, dependencies, standup, and the rest) so you can open any of them in a click. Each tab degrades to its underlying surface — the snapshot command, the Markdown summary, the report files on disk — so nothing is all-or-nothing. **Open Toolchain Monitor** still works and opens the Processes tab.
- **See which tool in your stack is the CPU hog — the toolchain monitor.** The Recipes group gains **Open the toolchain monitor**, a live panel (the new Saropa Dashboard) that shows only your detected toolchain's processes — editor, language servers, AI agents, dev servers, shells — grouped per tool with a live CPU bar and total RAM, sorted so the heaviest leads. The CPU figure is a two-sample live delta (load right now), not the misleading cumulative CPU time a single snapshot reports. Expand a tool to see its individual processes; end a single runaway with a confirm-gated **End task** that names the exact process and PID (OS and container rows are never killable). **Snapshot the toolchain** now writes that same grouped, live-CPU table to a dated report under `reports/` and opens it, to attach to a bug or a slow-machine message. An optional **heartbeat** (`saropaWorkspace.processMonitor.heartbeat.enabled`, off by default) samples on a timer into `reports/process-trend.csv` and warns only when a tool crosses a RAM or process-count ceiling — the leaked-server and helper-swarm cases — and feeds the panel's load sparkline. Reading the process table is harmless; nothing is transmitted, and a process is only ever ended by an explicit, named action.
- **Snapshot your machine's processes to a dated report.** A new **Process Monitor** group adds **Snapshot the toolchain**, which captures the current OS process table (memory and CPU time) to a dated file under `reports/` and opens it — a shareable record to attach to a bug or a slow-machine report. Works on Windows, macOS, and Linux.
- **Catch the project that freezes VS Code on open — the workspace bloat scan.** VS Code crawls your whole workspace on folder-open except a short default list (node_modules, .git), so any directory that grows large and isn't in `files.watcherExclude` makes the file watcher pin a CPU core and hang the window — test caches, build outputs, generated blobs. The new **Workspace bloat scan** (a scheduled recipe, daily 04:45, disabled until promoted, or run on demand) measures each immediate child directory and flags any past a size or file-count ceiling (defaults 1 GB / 50,000 files) that VS Code would crawl, plus any project that depends on the `@vscode/test-(electron|cli)` downloader but doesn't exclude `**/.vscode-test/**` (that cache grows without bound — one real project reached 16 GB). It writes a dated `reports/<stamp>_workspace_hygiene.md` with the exact `files.watcherExclude` line to add, opening it only when something crosses a ceiling. Two one-click fixes for the open project: **Guard this project** merges the watcher excludes into `.vscode/settings.json`, and **Prune .vscode-test** deletes the cache after a confirm that names the size reclaimed. A `saropaWorkspace.hygiene.roots` setting extends the scan across sibling projects (report-only for projects other than the open one). Ceilings are configurable under `saropaWorkspace.hygiene`.
- **Find the empty and oversized files cluttering your project — hygiene scan.** A new **Scan for Empty & Oversized Files** recipe (in the Workspace group, or the command palette) recursively crawls the project and reports the outliers at the extremes: empty (zero-byte files, zero-child folders) and oversized (files and folders past a size ceiling). It writes a structured, dated `reports/<date>/<time>_filereport.json` you can diff run-to-run, and raises a sticky notification naming the issue count with an **Open report** action (a clean scan reports "no issues" and still writes the report). Mode (`empty` / `oversized` / `both`), the size ceilings, an optional under-size floor, `.gitignore` handling, and extra exclude globs are all configurable under `saropaWorkspace.hygiene.*`; a built-in ignore set keeps the crawl out of `node_modules`, `.git`, and build output, and symlinked folders are never followed.
- **Save a hygiene scan with its own scope and thresholds.** Beyond the one settings-driven whole-project scan, **New Hygiene Scan** (Shortcuts title menu `···`, or the command palette) walks you through a scope folder, what to report (empty / oversized / both), and the size ceilings, then saves it as a reusable shortcut with an auto-generated name like *Hygiene: src (oversized, files >50MB)*. Double-click it to re-run that exact scan, or give it a schedule — so you can keep several targeted scans (a strict one for `assets/`, a loose one for the whole repo) side by side.
- **Read the exact Saropa Lints Code Health score — no report to open.** With the Saropa Lints extension installed, **Show Saropa Lints Code Health Score** (the Saropa Suite group, or the command palette) reads the Lints public API directly and reports the precise 0–100 score with its error / warning / info breakdown and a one-click path to the full Code Health dashboard. If no analysis has been run yet it offers to run one first; if only a partial sweep exists it says so rather than showing a misleading number.
- **A richer Sunrise project stats report — your codebase by language.** The scheduled **Sunrise project stats** ritual now writes a per-language breakdown of the tracked codebase — files, lines, and each language's share of the total — alongside the recent commits and contributor shortlog, all in one dated report it opens for you. Tracked files come from `git ls-files` (so ignored paths are skipped for free) and the aggregation runs cross-platform, with a file cap, a per-file size cap, and binary-file skipping so a large repo never freezes the run.
- **Boot the whole Saropa suite in one action.** When two or more Saropa Suite tools are detected (Saropa Lints, Drift Advisor, Log Capture), a new **Boot the Saropa suite** recipe runs each tool's start action in sequence — open the Drift inspector, run a lint analysis, open a capture log — for whichever tools are installed.
- **See which shortcuts earn their place — View Run Analytics.** A new **View Run Analytics** action (the Shortcuts view title menu, the Recent group's right-click menu, or the command palette) opens a read-only summary of your local run history: total runs, your most-run shortcuts, this session's success/failure results, and recent run times. It reads only the on-device run history — nothing is transmitted — and respects the same controls as the rest of it: turn run history off and there's nothing to show, and **Reset Run History** clears it.
- **More recipes, detected from your project.** The recipe catalog gains everyday actions when the markers are present: **Format code** (prettier / `dart format` / `cargo fmt` / `gofmt` / ruff or black), **Clean build artifacts** (flutter / cargo / go, or a `clean` package script), and **Upgrade dependencies** (npm / pub / cargo / go) join the run group; **Open commit history** for the current branch joins the open group alongside the existing branch and pull-request links; and one-click **Open the README / CHANGELOG / LICENSE / contributing guide** appear whenever those files exist at the project root. Like every recipe, each is only offered when its marker is detected, and remove one to keep it from re-appearing.
- **Each detected recipe now explains what it does and where it came from.** Clicking a recipe (open-on-GitHub, run-tests, a scheduled ritual, a Saropa Suite action, and the rest) opens a detail describing what running it would do and which project file it was detected from; the same text appears on hover. The explanation carries over if you promote the recipe to a saved shortcut.
- **Your active AI conversations, saved where you left them.** Saropa Workspace now scans your project's chat folders (`.claude`, `.cline/tasks`, `docs/chats` by default, configurable) and surfaces the most recently touched Claude/AI threads in a new **Active AI Threads** group — so the conversation where you were refactoring a component is one click away instead of a hunt through a wall of identically titled tabs. A thread opens its chat on claude.ai when the transcript carries a link or id, or opens the local transcript file otherwise. Only the freshest ten are shown; remove one and it stays gone (restore them with **Restore Recipes**). The group also offers a **Start a new Claude chat** shortcut whenever a chat folder is present. Turn the scan off entirely with `saropaWorkspace.aiContext.enabled`.
- **Free a wedged port without leaving the editor — the "port blocked" savior.** When a background shortcut fails to start because a port is already in use — a zombie dev server from a crashed run still holding `:3000` — the failure toast now reads the port from the run's own output, finds the process holding it, and offers **Kill process & retry**. It names the exact process and PID (e.g. *Port 3000 is held by node.exe (PID 4512)*), and the kill is gated behind a modal confirm that names the same PID and image before anything is stopped — never an automatic kill, and it refuses to touch the OS/init processes or VS Code's own host. On a confirmed kill it frees the port and re-runs the shortcut in one click. When the holding process can't be identified, the toast instead names the port and offers **Inspect Port**, opening a terminal pre-filled with the lookup command so you can free it by hand. Detection covers the common phrasings (Node `EADDRINUSE`, dotnet bind failures, `address already in use`) across Windows (`netstat`/`tasklist`), macOS, and Linux (`lsof`/`ps`); it applies to background runs only, since terminal and external-window runs don't capture output to read the port from.

---

## [1.3.0]

Tame a long shortcut list: filter by text and by Scripts/Files/Failed chips, tag shortcuts into focus modes, scope shortcuts to a git branch, keep several named shortcut sets per workspace, and section the tree with comments and separators. Shortcuts can now show a live file metric, the last lint/test result, an expiry countdown, and a run count — and a tab you've kept pinned for hours gets offered as a durable shortcut. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-3-0)

### Added

- **Find a shortcut instantly — filter the Shortcuts view by text and chips.** A new **Filter Shortcuts** button on the Shortcuts toolbar opens a find bar: type and the tree collapses to matching shortcuts as you go (matching a shortcut's name, path, or command), hiding any group that has no match. Three buttons in the bar narrow by kind and state — **Scripts** (action shortcuts), **Files** (file shortcuts), and **Failed** (shortcuts whose last run this session failed) — and combine with the text. While a filter is active the toolbar shows a filled filter icon and a one-click **Clear Shortcut Filter**, and a line under the view title always names what's filtered and how many shortcuts are hidden, so a narrowed tree never reads as lost shortcuts. The filter is remembered per workspace.
- **Tag your shortcuts and focus the view on one "mode" at a time.** Right-click a shortcut and choose **Tag Shortcut** to give it freeform tags like `ops`, `dev`, or `review` — reuse existing tags from the list or add new ones — shown as `#ops` chips on the row and in the hover. The Shortcuts toolbar's **Filter Shortcuts by Tag (Mode)** button then lets you pick one tag: the tree collapses to just those shortcuts and the groups that hold them, hiding everything else; choose **Show all shortcuts**, **Clear Tag Filter**, or the toolbar's clear button to restore. The active mode is always named in the filter banner with a count of what's hidden, so a focused tree never reads as lost shortcuts. Tags share the same filter as text search and the Scripts / Files / Failed chips, so a tag mode composes with them. (This filters the Saropa Shortcuts view only — distinct from **Focus on Saved Files**, which hides non-saved files in the Explorer.)
- **Link a shortcut to a git branch — the context time-machine.** A shortcut can now be scoped to the branch you're working on: right-click it and choose **Link to Current Branch / Show on All Branches**, and it shows in the Shortcuts view only while that branch is checked out. Switch branches and the tree re-filters live — your `feature/auth` refactor shortcuts disappear when you jump to `main` for a hotfix, and reappear the moment you switch back. A linked shortcut wears an `on <branch>` chip so it always reads as branch-scoped, and unlinked shortcuts (the default) keep showing on every branch. Nothing is ever silently lost: when a branch can't be read the shortcut stays visible, and a **Show Shortcuts from All Branches** toolbar button appears whenever branch filtering is hiding something — one click reveals every branch-linked shortcut (the escape hatch for a shortcut tied to a deleted branch), and **Filter Shortcuts by Current Branch** switches back. Branch detection reads `.git/HEAD` directly (no `git` process, no dependency) and the choice is remembered per workspace.
- **Keep separate sets of shortcuts per workspace and switch between them in a click — multiple favorite sets.** A workspace can now hold several named **shortcut sets**, each its own collection of project shortcuts and groups, with exactly one active at a time. A new **shortcut set switcher** in the status bar shows the active set's name; click it to switch sets or to create, rename, duplicate, or delete one — and the same actions live in the Shortcuts toolbar `···` menu (**Switch / New / Rename / Duplicate / Delete Shortcut Set**). Switching repaints the tree to the chosen set's shortcuts instantly. **Global shortcuts are shared across every set** (a global favorite is cross-workspace by definition), so only your project shortcuts change as you switch. Creating a set starts its project shortcuts empty; duplicating copies the current set's shortcuts and groups into an independent copy and switches to it. Every action names the set it acted on, and deleting a set asks first (it removes that set's project shortcuts; global shortcuts are untouched, and you can never delete the last set). Existing shortcuts migrate untouched into a starter set named **Default** — single-set behavior is unchanged and the switcher stays hidden until you create a second set.
- **Label and divide a long shortcut list with comments and separators.** Two new non-runnable entries organize a crowded Shortcuts view: a **comment** (a text note like *Deploy scripts* or *Daily checks*) and a **separator** (a horizontal divider line). Add either from the Shortcuts toolbar `···` menu (**Add Comment...** / **Add Separator**) to append it, or from a shortcut's right-click menu to drop it right after that shortcut. They drag and reorder like any shortcut, so you can section your list however you like, and they round-trip through shortcut-set export/import. Neither ever runs or opens — a click does nothing, they carry no run badge, and they never appear in the Run Shortcut palette or a "top shortcut" keybinding. Rename a comment from its right-click menu; remove either with Remove.
- **Give a shortcut an expiry date — it removes itself when its time is up.** A new **Shortcut Expiry (Time-Bomb)** submenu on a shortcut's right-click menu lets you set a shortcut to auto-remove: **Keep Until...** picks a moment (in 1 hour, end of today / tomorrow / Friday, or a custom date and time), and **Keep Until Branch Changes** ties the shortcut to your current git branch so it clears the moment you check out a different one. A bombed shortcut wears a watch glyph and shows its countdown (`2h left`) on the row, with the exact deadline in the hover; **Clear Expiry** defuses it. When a shortcut expires it is removed quietly with a single toast that names what went and offers **Undo** — and only shortcuts you explicitly time-bombed ever auto-remove, so a normal shortcut is never touched. The cure for adding `db_migration_v42.sql` as a shortcut for today and finding it still there six months later.
- **Watch a file's size, lines, or last-change live on its shortcut — and get a toast when it grows too big.** A file shortcut can now carry a **live metric** badge: its **file size** (`bundle.js · 245 KB`), **line count**, or **last modified** time, refreshed on the shortcut as the file changes on disk — so you can watch a bundle shrink, a Docker context grow, or a dump file fill without switching to a terminal and typing `ls -lh`. Set it from a shortcut's right-click menu (**Set Live Metric...**), and for the size metric give it an optional limit (`250kb`, `5mb`, `1gb`): the badge turns to a warning and a one-time toast names the file and its new size the moment it crosses that limit, then stays quiet until it crosses again. It is opt-in per shortcut, so it costs nothing until you ask for it — each metric'd shortcut gets a single narrow file watcher (no polling), change bursts are debounced into one read, and line-counting a very large file falls back to showing its size so a multi-GB file is never read into memory.
- **The Project Files and Recipes views show how many items they found.** The Project Files section now carries a count next to its title — the total number of surfaced files (README, CHANGELOG, manifests, and the rest) across your open folders — and the Recipes section likewise shows the total number of detected recipes, so you can see at a glance how many there are without expanding either. Both counts update live as files are saved, your file list changes, or recipes are re-detected, and an empty (or disabled) view shows no number rather than a "0".
- **See what the last lint sweep or test run found, right on the shortcut.** A shortcut that runs a linter / analyzer or a test suite now badges itself with the result of its last run: a compact `3✖ 5⚠ 2ⓘ` (errors / warnings / info) for a lint sweep, `12✓ 1✗` for a test run, and `✓` when a re-run comes back clean — so the dawn lint sweep and test-trend rituals tell you the outcome without opening the report. The full breakdown is in the hover. Counts are parsed from the run's own output (Dart/Flutter analyze, ESLint, tsc; Dart/Flutter test, Jest, vitest, mocha, pytest, cargo test) and kept on this machine for the session only.
- **Focus the Explorer on just your saved files.** A new **Focus on Saved Files** action (Shortcuts title menu `···`, or the command palette) drives VS Code's `files.exclude` to hide everything in the Explorer except your saved files and the folders that lead to them — a favorites-only workspace view. It walks only the directories on the way to a favorite, so a huge tree stays fast, and your own existing file filters are preserved and restored exactly when you choose **Exit Focus on Saved Files**. The toggle survives a window reload, and folders with no saved files inside them are left untouched.
- **A badge on the activity-bar icon counts shortcuts you haven't used yet.** The Saropa Workspace icon shows the number of saved items you have not yet opened or run, so newly added shortcuts are easy to notice. Opening or running a shortcut clears it from the count, and the badge disappears once you've used everything (it never shows a zero).
- **A shortcut's hover now shows how many times you've run it.** Each shortcut's tooltip includes its lifetime run count (kept on this machine only, alongside the Recent list), so the shortcuts that earn their place are easy to spot. The count is hidden when run history is turned off.
- **Follow a log file live — tail -f inside the editor.** Right-click a file shortcut → **Toggle Log Follow (tail -f)**. With follow on, opening that shortcut scrolls to the end of the file and keeps it pinned to the newest lines as the file grows on disk, so a running process's log stays at the bottom without you closing and reopening the tab. Turning it on offers to open the file right away; turning it off stops the auto-scroll immediately. Applies to file shortcuts only, and the follow lives only while the tab is open.
- **Saropa offers to save a tab you've kept pinned for hours.** When you pin an editor tab (right-click the tab, Pin) and leave it pinned past a threshold — 2 hours by default — Saropa Workspace offers to add that file as a shortcut, either **Add to workspace** (shareable via the repo) or **Add globally**. A manually pinned tab is a strong "this file matters" signal, so this turns it into a one-tap durable shortcut. The timer is tracked on this machine only and never transmitted; a tab pinned before the window opened starts counting from open (so it's never offered on data we can't date). Each file is offered at most once, and **Don't ask again** suppresses it permanently — reversible with the **Restore Pinned-Tab Suggestions** command. Tune the wait with `saropaWorkspace.suggestPinnedTab.afterHours`, or turn the whole prompt off with `saropaWorkspace.suggestPinnedTab.enabled`.

### Changed

- **The Project Files section now starts collapsed.** Project Files opens collapsed so the Shortcuts and Recipes views stay front-and-center when the sidebar loads; expand it when you want it. Because it's collapsed, its file scan is also deferred until the first time you open it — nothing is read from disk for that view until you ask for it.
- **The Recent group now starts collapsed.** Your last-run shortcuts stay one click away under **Recent**, but the group no longer opens expanded and pushes your own Project and Global shortcuts down the view. Expand it once and it stays open the way you left it.

---

## [1.2.0]

Shortcuts can now run themselves and each other: chain one shortcut after another or after a build, publish, or git commit/push; schedule with days-of-week, every-N-hours/days, cron, or run-on-workspace-open; run on save or when you step away; and compose recipes into routines, with a Morning routine that runs itself. Pause a shortcut without losing its schedule, run only one instance at a time, and shape it all in a new visual Schedule & Workflow Planner. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-2-0)

### Added

- **Chain shortcuts so one runs after another — and after build, publish, or git.** A new **Configure Triggers** action (a shortcut's right-click menu, the `2_edit` group) sets what auto-runs a shortcut beyond its schedule: **run after a shortcut** (optionally only when that shortcut succeeded), or **run after an event** — *build*, *publish*, *git commit*, or *git push*. "Run X after Y" and "run Z after Y" are independent links, so one finished job can fan out to several. *build* / *publish* fire when a shortcut you mark (its **emits** setting) as that kind of step finishes; *git commit* / *git push* are detected straight from the repo's `.git` logs (no `git` process spawned), so a post-commit job just works. The chain engine guards against loops with a short per-shortcut cooldown, and every auto-run is logged in the output channel as an audit trail. A failed source skips its post-steps; an untracked run (terminal / external) chains on dispatch.
- **Flexible schedules — days of the week, and every N hours or days.** **Configure Schedule** gains a **Days of week** field: pick the weekdays a daily time runs on (with one-tap **Weekdays** and **Weekends** shortcuts; empty means every day), so "weekdays at 9am" is a first-class schedule. The repeat interval is no longer minutes-only — a custom interval now asks for a unit (minutes / hours / days), so "every 3 days" is three taps instead of arithmetic. Existing schedules are unchanged.
- **Schedule a shortcut with cron, build it without typing cron, or run it on workspace open.** A shortcut's schedule now takes a full **5-field cron expression** (minute hour day-of-month month day-of-week — standard syntax with lists, ranges, steps, and 3-letter month/day names), computed by the same next-fire engine as the daily time and repeat interval, so the soonest of them all wins. You almost never type raw cron: **Configure Schedule** gains a **Cron schedule** builder that composes the common ones for you — *every weekday at a time*, *every day at a time*, *a weekday each week*, *the 1st of each month*, *every few minutes during work hours (Mon–Fri 9–5)*, *every hour on the hour* — and an **Advanced** path validates a hand-typed expression live before it can be saved. A new **Run on workspace open** toggle fires the shortcut once each time you open the workspace, shortly after the window settles, de-duplicated so a window reload does not re-run it. The cron parser is in-repo and dependency-free.
- **Run a shortcut automatically when its file is saved.** **Configure Run** gains a **Run on save** toggle: turn it on for a script shortcut and Saropa Workspace runs it every time you save that file — the Code-Runner "run on save" convenience, scoped to the exact shortcut you choose. Off by default, so a save never triggers an unexpected run; it applies only to a runnable file shortcut (a plain file with no run command, or an action shortcut, has nothing to run on save).
- **Run a heavy shortcut while you step away — the coffee-break runner.** A shortcut can now carry a **Run when idle** trigger: after a set number of minutes with no VS Code interaction (focus, cursor movement, switching editors), the shortcut runs once in the background, so a slow pre-push check or integration suite fires while you are away from the keyboard instead of stalling your typing. Add it from **Configure Triggers → Run when idle...** (default 3 minutes). It always runs in the background channel — never the terminal or a pop-out window — and badges its result on the shortcut, so a finished run is waiting when you return. It fires at most once per idle stretch and re-arms only after your next burst of activity; a shortcut that needs interactive input is skipped (an unattended run cannot answer a prompt). "Idle" means no VS Code interaction — it does not track mouse movement elsewhere on your machine.
- **Run a block of recipes back-to-back — routines, and a Morning routine that runs itself.** A new **routine** shortcut is a recipe of recipes: an ordered set of your existing recipe shortcuts that run one after another as a single action. Select two or more shortcuts (Ctrl/Cmd-click), right-click, and choose **New Routine from Selection** to compose them; or let the **Morning routine** be auto-offered when a project already has two or more morning rituals (it pre-fills, in run order, the workspace bloat scan, dawn lint sweep, sunrise project stats, standup digest, and PR review queue). Members run strictly in sequence (so report-writing rituals don't overlap and spike the CPU), continue-on-failure — one broken member never blocks the rest — and the routine writes a one-screen summary linking each member's outcome, opening it only when something needs you and badging itself red if any member failed. The Morning routine carries one schedule (daily 08:00, disabled until you promote it), so a single timer drives the whole block; **Run now** fires it on demand. Routines don't nest, and an interactive member is skipped in an unattended (scheduled) run.
- **Pause a shortcut to stop it running on its own — without losing its schedule.** Right-click any shortcut and choose **Pause** to suspend every automatic run: the scheduler stops firing it, chained triggers (after another shortcut, after a build/publish/commit/push) and run-on-idle ignore it, it emits no events of its own, and run-on-save no longer launches it. Its schedule and triggers stay exactly as configured, so **Unpause** resumes right where it left off — pausing is "stop running this by itself," not "delete the automation." A paused shortcut still runs the moment you click it (or pick **Run**), so a manual run is always one tap away. The row reads `paused` with a muted icon and a hover that explains what's suspended, and the menu swaps **Pause** for **Unpause** depending on the shortcut's state.
- **A shortcut won't run on top of itself — one run at a time by default.** Every shortcut is now single-instance: while one of its runs is still in progress, a scheduled slot, a chained trigger, or a run-on-save is skipped (and logged) rather than starting a second — so an hourly job that hangs no longer stacks up copies of itself. Click a shortcut that's already running and Saropa asks first: **Stop and re-run**, **Run anyway**, or **Show output**. The guard sees the runs Saropa tracks (background and report runs); a run sent to the integrated terminal or an external window is fire-and-forget and can't be tracked, so use a **cross-process lock** for those. Both settings live in **Configure Run**: switch **Concurrent runs** to *Allow* to let a shortcut overlap, or set a **Cross-process lock** name. A lock name is shared across VS Code windows, terminals, and any script that honors the same convention (the lock file lives in your system temp folder), so a heavy job guarded by a name like `nllb-gpu` refuses to start while a live holder owns it anywhere on the machine — and a crashed holder is detected and cleared automatically, so a lock never wedges a shortcut permanently.
- **Restore your working context on open — a workspace boot sequence.** Define an ordered set of shortcuts (open the key files, start the dev server) that runs when the workspace opens. **Configure Workspace Boot Sequence** (Shortcuts title menu `···`, or the command palette) lets you add shortcuts, reorder or remove each step, toggle whether the sequence runs on open, and choose whether a failed step stops the rest. On open you're asked once before anything runs — declining skips it for the session (nothing ever runs silently) — and each step shows its own outcome, with a per-step log in the output channel. Run it any time with **Run Workspace Boot Sequence**. A step whose shortcut was since removed is skipped, never blocking the rest.
- **See and shape your automation visually — the Schedule & Workflow Planner.** A new **Open Schedule & Workflow Planner** button (the Shortcuts view toolbar, or the command palette) opens a panel with three linked views. **Day** plots every daily-scheduled shortcut on a 24-hour ruler with a live "now" line, and lists the repeating-interval shortcuts as cadence chips. **Week** is a 7-day × 24-hour calendar where each scheduled shortcut is a **draggable block** — drag it up or down to retime (snaps to 15 minutes), or across to another weekday to move it; the schedule is rewritten and the scheduler re-armed live. **Workflow** is a node graph of your shortcuts and the events they chain off: drag a shortcut's handle onto another shortcut to chain them, drag an event from the **toolbox** onto a shortcut to run it after that event, right-click a node for run / schedule / triggers / remove, or right-click the canvas for a searchable link builder with autocomplete. Node positions are remembered. The panel is local-only (strict CSP, no network), themed to your editor, and every action routes through the same run and store paths the tree uses.
- **Make one shortcut wait for another to succeed.** In **Configure Run** a new **Depends on** field lets a shortcut name a prerequisite — say *Deploy* depends on *Build*. Until *Build* has run successfully in the current session, *Deploy* shows a lock icon and a "waiting on Build" note, and trying to run it is blocked with a one-click offer to run *Build* first. The dependency is session-scoped (a fresh window starts with nothing satisfied, so a stale build can't be deployed), and a prerequisite that's since been deleted never leaves a shortcut permanently locked.
- **Edit the shortcuts file by hand, see the tree update live.** A new **Edit Shortcuts Config (JSON)** action (Shortcuts title menu `···`, or the command palette) opens the raw `.vscode/saropa-workspace.json` for direct editing — the power-user path alongside the GUI editors. Save your edits and the Shortcuts view refreshes immediately, no reload. With several workspace folders open you pick which folder's config to edit, and the file is created (empty and valid) if it doesn't exist yet.

### Changed

- **A scheduled shortcut's run action now reads "Run now".** On a shortcut that carries a schedule, the right-click **Run** is relabeled **Run now**, so firing the job ahead of its next timer — to test it or get a fresh result — reads as intentional rather than as a generic run. It runs exactly the same way; only the label changes.

---

## [1.1.0]

Bring your existing favorites with you and manage saved files in place: import from Bookmarks, Favorites Panel, and two more favorites extensions (sections and dividers included); add files anywhere as shortcuts — external folders, remote/virtual filesystems, or a single line in a huge file; and create, duplicate, rename, copy, lock, or template a saved file without leaving the Shortcuts view. Export and import whole shortcut sets as a file. [saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-1-0)

### Added

- **Import from two more favorites extensions — Bookmarks and Favorites Panel.** **Import Favorites** now also brings in alefragnani **Bookmarks** (`.vscode/bookmarks.json`, when saved in the project): every line-level mark becomes a line shortcut that jumps back to that exact line, keeping its label. It also imports sabitovvt **Favorites Panel** items from your settings: a file entry becomes a file shortcut, a URL a url shortcut, a VS Code command a command shortcut, a program/terminal line a shell shortcut, and a multi-step sequence a macro — carrying each item's icon and color. Re-running the import never duplicates what's already saved, and any entry with no shortcut equivalent (an insert-code action, a project-switch folder) is listed in the output channel and skipped rather than aborting the import.
- **Keep your favorites' sections when you import them — comments and dividers come across too.** Importing an oleg-shilo **Favorites Manager** list now carries its sectioning into the Shortcuts view: a `#` comment line becomes a comment shortcut (the text after the `#`) and a blank-line divider becomes a separator, landing in the same order among the file shortcuts they sit between. Runs of blank lines collapse to a single divider and a stray leading or trailing blank is ignored, so the file's own formatting never leaks extra dividers. Your file shortcuts still import once and only once; the section labels and dividers are positional, so each import lays them out exactly as the source file has them.
- **Import favorites from two more extensions.** **Import Favorites from Other Extensions** now also reads oleg-shilo's *Favorites Manager* text lists (`.vscode/fav.local.list.txt` or `.fav/local.list.txt`, one `path` or `path|alias` per line, with `#` comments — an alias becomes the shortcut's name) and howardzuo's `favorites.resources` setting, alongside the existing kdcro101 `.favorites.json`. Import stays idempotent (running it twice adds no duplicates), and any entry it can't add as a shortcut — a folder/group entry, a blank or malformed line, an unparseable file — is now listed in the output channel and skipped rather than silently dropped, with a one-click **Show Output** on the result when anything was skipped.
- **Add any file on disk as a shortcut, even outside this workspace.** A new **Add External File…** action (the Shortcuts view title menu, or the command palette) opens a file picker and adds whatever you choose as a global shortcut — so a schema or config in another local repo is one click away without opening a second VS Code window.
- **Add files on remote and virtual filesystems as shortcuts, not just local ones.** Global shortcuts now keep the full resource URI when you add a file that lives on a non-local filesystem — a Remote-SSH / WSL / dev-container host, or a virtual file provider — so opening the shortcut reaches the right machine instead of a wrong local path. **Add External File...** and **Add Active File as Shortcut (Global)** in a remote window add the remote file correctly, and the shortcut opens, peeks, reveals, and round-trips through export/import like any other. Local shortcuts are unchanged (still stored as a plain path), and shortcuts saved by earlier versions keep working. (Running a script on a remote host is unchanged — this covers adding and opening.)
- **Turn a file shortcut into a template.** Right-click a file shortcut and choose **Use as Template…**, type a new name, and Saropa Workspace duplicates the file with a casing-aware rename of the file's base name throughout — `base_controller.ts` with `BaseController`/`base_controller`/`BASE_CONTROLLER` becomes `user_account.ts` with `UserAccount`/`user_account`/`USER_ACCOUNT` — then opens the copy. The original is untouched, and an existing file is never overwritten.
- **Manage saved files without leaving the Shortcuts view — create, duplicate, rename, copy, delete.** A file shortcut's right-click menu (the new `4_file` group) now carries five lightweight file-manager actions: **New File Here** creates a file next to the shortcut and adds it; **Duplicate File** makes a byte-for-byte copy (`report.md` → `report copy.md`) and adds it; **Rename File on Disk** renames the file and follows it with the shortcut, so its run config, schedule, and icon survive; **Copy File To...** copies it into a folder you pick; and **Delete File** moves it to the system trash (recoverable) after a confirm, then offers to remove the shortcut. Each names the file it acted on, never overwrites an existing file, and works on file shortcuts only.
- **Lock a saved file read-only from the tree.** Right-click a file shortcut and choose **Lock / Unlock File (Read-only)** to flip the file's read-only attribute on disk — the "stop me (or a script) from clobbering this by accident" guard, without leaving the Shortcuts view. It toggles the real filesystem attribute (not a VS Code-only flag), so a locked file is read-only everywhere; the confirmation names the file and tells you which state it's now in.
- **A shortcut whose file was deleted is now flagged, and clicking it offers a fix.** When a saved file no longer exists on disk, the shortcut shows a warning icon and a "file not found" hover instead of looking normal. Clicking it (to open or run) no longer hits a cryptic "cannot open file" error — instead a message names the shortcut and lets you **Relocate...** it to the moved or renamed file (keeping its run settings, schedule, and icon), **Remove** it, or **Show in Folder** to go find it. Shortcuts are never removed automatically, since a missing file is often temporary (a branch switch or a regenerated build artifact).
- **Add a shortcut to a specific line in a big file.** Put your cursor on the function you keep coming back to in a 3000-line file, right-click → **Add This Line as Shortcut** (or run it from the command palette). Opening that shortcut later jumps straight to the line and flashes it, instead of dropping you at the top of the file to scroll. The same file can have shortcuts to several different lines. The target is line-based, so heavy edits above it can shift it; it's always clamped to a valid line so it never points past the end.
- **Extensionless `#!` scripts now run through the interpreter they declare.** When a shortcut has no command prefix set and its file type has no default interpreter, Saropa Workspace reads the file's shebang (`#!/usr/bin/env python3`, `#!/bin/bash`, …) and runs it through that interpreter instead of relying on the file's executable bit — the same way Code Runner handles a *nix script with no extension. A file with no shebang still runs directly, as before.
- **Share a whole shortcut set as a file — export and import.** **Export Shortcuts to File** (Shortcuts title menu `···`, or the command palette) writes your shortcuts and their groups to a versioned `.json` you can commit or send to a teammate; choose project shortcuts, global shortcuts, or both. **Import Shortcuts from File** reads it back in — additive and idempotent, so it never overwrites your existing shortcuts: a shortcut already present (a file shortcut by path, an action shortcut by name and kind) is skipped, and groups are recreated (reusing a same-named group rather than duplicating it). Importing never runs a shortcut. Round-trips the full set — groups, run config, and icons.

### Changed

- **The Global Shortcuts header is hidden until you have a global shortcut.** An empty **Global Shortcuts** row no longer sits in the tree showing "0" — it appears the moment you create your first global shortcut and disappears again if you remove them all. Project Shortcuts always shows, since it's where a new shortcut lands.
- **Shortcut rows are easier to scan.** A shortcut's row no longer crowds its branch and tag chips inline alongside the run state, path, and metric — those two move to the hover, where they already had their own line — so the row leads with what's actionable (run state, the path or action, and any live metric) instead of a long dotted string that truncated unpredictably in the narrow sidebar. Hover any shortcut to see its linked branch and tags.
- **The Shortcuts toolbar shows fewer, clearer buttons.** The title bar now carries four everyday actions — filter, filter by tag, run a shortcut, and refresh (plus the branch toggles when they apply) — and moves the less-frequent ones into the `···` overflow menu: **Open Schedule & Workflow Planner**, **New Group**, and **Restore Auto-Shortcuts**. Everything is still one menu away, and the toolbar reads at a glance.
- **Saropa tells you how shortcuts work, once.** Every shortcut's hover now ends with a reminder — *Single-click opens · double-click runs* — and the first time you have a shortcut, a one-time tip states the same, so the core gesture is never a mystery (especially if you added the shortcut from the editor or Explorer menu and skipped the empty-view hint). The tip shows at most once, ever.

### Fixed

- **Faster startup.** The activity-bar view no longer runs two whole-workspace file searches every time the window opens. Auto-shortcut patterns that name an exact file (the defaults `pubspec.yaml` and `analysis_options.yaml`) are now resolved with a direct file check instead of a project-wide search, so a project that has neither no longer pays a search cost on launch.

---

## [1.0.1]

Run a script in its own pop-out terminal window — optionally as administrator.

[saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-0-1)

### Changed

- **The "Workspace Shortcut" menu now shows only the valid action.** Right-clicking a file (in the Explorer, the editor, an editor tab, or a shortcut row) shows **Add to Project Shortcuts** only when it is not already a project shortcut, and **Remove from Project Shortcuts** only when it is — and likewise for global shortcuts. The menu reflects the exact file acted on, not whichever editor is focused.

### Added

- **Auto-shortcuts can be dragged into folders.** Auto-detected shortcuts (the ones from `autoPins.patterns`, like `pubspec.yaml` and `analysis_options.yaml`, plus the "Workspace config" example shortcut) can now be dragged into and out of project folders, the same as explicit shortcuts. Their folder is remembered across reloads; deleting a folder moves its auto-shortcuts back to the top level.
- **New external window** run location. In **Configure Run -> Run in**, a shortcut can now launch in a separate OS terminal window outside VS Code (alongside the existing integrated-terminal and background-channel choices). The window stays open after the script finishes so its output is readable.
- **Administrator privileges** for an external window. When **Run in** is set to the new external window, an **Administrator privileges** toggle requests an elevated window (Windows UAC prompt; `pkexec`/`sudo` best-effort on Linux and macOS). Per-shortcut environment variables are not passed into an elevated window,  which is surfaced when a run drops them.

---

## [1.0.0]

Initial release featuring customizable file shortcuts, automated project recipes, and structured local script execution.

[saropa.com](https://saropa.com/developers/saropa-workspace/changelog/1.x/#v1-0-0)

### Added

- **Initial Release of Saropa Workspace** core functionality, providing seamless script and file shortcuts within VS Code workspace environments.
- **Dedicated Recipes View:** A standalone **Recipes** section in the sidebar, separate from the Shortcuts view. Auto-detected shortcuts (open on GitHub, run scripts, Saropa Suite tools) live in their own view so they never bury manual shortcuts, with **Restore Recipes** accessible in the view's title bar. Per-recipe actions include run, stop, show output, promote to shortcut, and copy path.
- **Submenu Shortcut Management:** Per-scope **Remove from Project Shortcuts** / **Remove from Global Shortcuts** actions are cleanly located inside the **Workspace Shortcut** submenu on a shortcut's context menu.
- **Extension Branding:** Brand-new extension and activity-bar icon designed as a clean, flat referee-whistle silhouette on the warm Saropa Suite tile, matching the Suite and Log Capture icons. 
- **Comprehensive Documentation:** Full README detailing all shipped capabilities—recipes, shortcut groups with drag-and-drop, the Run Shortcut palette and overrides, keybindings, smart shortcut suggestions, run-target inference, the next-run status bar, stop/force-kill, and last-run status. A forward-looking `ROADMAP.md` focuses exclusively on future phases.
- **Project Files Shortcuts:** Add and remove shortcuts directly from the **Project Files** view via an inline add/remove toggle. Each row shows a "saved" tag when the file is already a shortcut in the project, updating dynamically as shortcuts change.
- **Workspace Shortcut Context Submenu:** Explicit add/remove actions for both scopes—Add/Remove to Project Shortcuts and Add/Remove to Global Shortcuts—available from the Explorer, editor tabs, editor body, file-shortcut rows in the Shortcuts view, and Project Files rows. Right-clicking an editor tab targets that specific file, while the in-body menu and command palette act on the active editor.
- **Recent Group and Local Run Telemetry:** A **Recent** group at the top of the sidebar lists recently run shortcuts across both scopes, displaying execution recency and a "(scheduled)" tag for unattended triggers. Single-click opens details while double-click or the play button re-runs. Powered by on-device, private local history that can be toggled off via `saropaWorkspace.telemetry.enabled` or cleared using **Reset Run History**.
- **Automated Recipe Detection:** Smart detection of project files to generate auto-detected shortcuts. Organized into logical subfolders (**GitHub**, **Build & Run**, **Workspace**, **Scheduled**, and **Saropa Suite**) with distinct color-coded icons. Actions supported include **url** (open link), **shell** (run command line), **command** (invoke VS Code command), and **macro** (ordered sequence). Detection is cached per folder for maximized load performance.
- **Scheduled Rituals:** Time-triggered recipes that run unattended and capture output to a dated file under `reports/`. Designed for tasks like dawn lint sweeps (featuring first-class Dart/Flutter support via `saropa_lints`), sunrise stats, standup digests, and security audits. Seeded as disabled by default until explicitly promoted to a shortcut.
- **Saropa Suite Integration:** Automated detection of sibling Saropa tools to populate dedicated subfolders in the Recipes section:
  - *Saropa Lints:* Run analysis, open Code Health dashboard, manage rule packs, open Package Vibrancy, and export OWASP reports.
  - *Saropa Drift Advisor:* Open browser viewer, SQL Notebook, offline Dart schema scans, schema diagrams, and portable reports.
  - *Saropa Log Capture:* Open capture logs, search logs, export session Flow Maps, and show the Signals panel.
- **Project Files View:** A read-only sidebar view listing key project files (README, CHANGELOG, manifests like `package.json`, licenses). Displays relative last-modified times and declared versions parsed from manifests or changelogs. Sorted alphabetically by filename.
- **Copy Path Action:** Right-click context action to copy a file's absolute path to the clipboard, supported across shortcuts, recipes, and Project Files lists. Copies action targets for non-file recipes.
- **Storage and Data Model:** Project shortcuts persist to `.vscode/saropa-workspace.json` (auto-created empty if missing), while global shortcuts save to the extension's synced `globalState`. Includes a synthesized **Workspace config** example shortcut in empty environments.
- **Configurable Auto-Shortcuts:** Glob pattern-based auto-shortcut seeding with sticky removal state and on-demand restoration.
- **Execution Environments:** Support for script execution via the integrated terminal or a background output channel, featuring per-shortcut prefixes, arguments, environment variables, and custom working directories.
- **Favorites Import:** One-time per-workspace prompt to import existing shortcuts from `.favorites.json` (kdcro101 format) or scan sibling directories using the **Scan Sibling Projects for Favorites...** command.
- **Run-Parameters & Schedule Editors:** Interactive QuickPick and input box management flows ("Configure Run...", "Configure Schedule...") to adjust shortcut parameters, terminal modes, and recurrence timers without hand-editing JSON.
- **Background Execution Management:** Live tracking of background and scheduled tasks with a spinning status indicator and immediate process tree termination capabilities (including Windows child processes).
- **Placeholder & Interactive Tokens:** Support for runtime-expanded tokens (`$workspaceRoot`, `$dir`, `$file`) alongside interactive tokens like `${prompt:Label}` and `${pick:a,b,c}` for dynamic execution parameters.
- **Shortcut Groups with Drag-and-Drop:** Ability to create named folders within Project and Global scopes, supporting arbitrary reordering and drag-and-drop mechanics.
- **Run-Target Inference:** Auto-detects targets when adding files like `package.json` (npm, pnpm, yarn, bun), `Makefile` (`make <target>`), or shebang scripts as shortcuts to instantly seed exact execution configurations.
- **Global Run Palette:** Global command `Saropa Workspace: Run Shortcut...` provides a searchable quick pick of all workspace and global shortcuts, indexed by recency.
- **Smart Shortcut Suggestions:** Proactively offers to add frequently opened files as shortcuts once they clear a configurable threshold (default: 6 opens), manageable via `saropaWorkspace.suggestions.enabled`.
- **Status Bar Integration:** A specialized status-bar item showcasing upcoming scheduled executions. Clicking the item highlights and expands the respective shortcut in the tree.
- **Custom Presentation Overrides:** "Set Icon & Color..." context options to assign curated product icons and theme-aware colors to distinct shortcuts for easy visual categorization.
- **Run Shortcut with Overrides:** Execute shortcuts with one-off argument, directory, or environment variable modifications without altering the underlying saved configurations.
- **High-Performance Architecture:** Instant shortcut operations powered by cached folder-level glob scanning to avoid full workspace rescans during modifications.
- **Robust Submenu Targeting:** Workspace Shortcut submenu handles row-level Explorer and Project File interactions without triggering duplication warnings.
- **Context-Aware Tab Pinning:** Tab context menu bindings accurately track right-clicked file URIs rather than falling back to the active editor.
- **Accidental Execution Safeguards:** Single-clicking heavy or shell-based recipes opens a descriptive modal workflow rather than triggering side-effects immediately.
- **Process Termination Visibility:** Stopping an active background run updates the UI state with a distinct **stopping...** badge until process exit validation.
- **Fail-Safe Terminations:** Graceful background stops automatically escalate to a forced kill sequence if unresponsive, alongside an explicit **Force Kill** user action.
- **Asynchronous Multi-Root Loading:** Out-of-band, parallel filesystem probing ensures workspace rendering is never blocked by recipe discovery routines across multi-root structures.
- **Header Context Isolation:** Tree-view structural group headers (Project Shortcuts / Global Shortcuts) explicitly ignore individual shortcut actions like Rename or Remove.
- **Smart Double-Click Router:** Double-clicking non-runnable assets (e.g., Markdown, images) safely opens them within the native editor workspace with an explanatory notice rather than piping raw paths to a shell instance.
