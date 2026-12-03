import * as vscode from "vscode";
import * as path from "path";
import {
  FolderWatch,
  FolderSnapshot,
  FolderWatchDelta,
  FolderWatchStore,
  diffSnapshots,
  isEmptyDelta,
  isWatchMuted,
  WATCH_MUTE_MS,
  watchAlertsIn,
  watchKind,
  watchDisplayName,
} from "../model/folderWatch";

import { scanFolderTarget, scanRepoTarget, repoPollIntervalMs } from "./folderWatchScan";
import { toastFolderDelta, toastRepoItems } from "./folderWatchToast";
import { deltaUri, seenInWindow, windowFiles, withoutSeenFiles, WindowFiles } from "./folderWatchOpen";
import { l10n } from "../i18n/l10n";
import { GitHubRequestError, repoIssuesUrl } from "../github/githubClient";
import { GitHubWatchItem, RepoScanError } from "../github/githubTypes";

// Engine for the folder/file watches (PLAN_FILE_AND_FOLDER_WATCH). Two jobs:
//   1. On startup, scan each enabled watch and diff it against the cached baseline,
//      so files written while the window was closed are surfaced the moment it
//      opens (the explicit "must be on startup" requirement).
//   2. While the window is open, a FileSystemWatcher per watch reacts to new/
//      changed files and toasts the delta live.
// Both paths funnel through the same scan -> diff -> toast -> re-cache routine, so
// there is one definition of "what changed" and the baseline stays authoritative
// for the next startup. Disposable so every watcher and timer is torn down on
// deactivation (a leaked FileSystemWatcher survives a reload and double-fires).

// Delay before the startup scan runs, so it lands after activation completes rather
// than competing with it for IO. Short enough that a closed-window arrival is
// surfaced promptly once the window is up.
const STARTUP_SCAN_DELAY_MS = 1500;

// Coalesce a burst of filesystem events into one rescan. A single save or a
// multi-file write (a report generator, a git operation) touches the tree several
// times in quick succession; 500 ms absorbs the burst while still feeling prompt.
const DEBOUNCE_MS = 500;

// Whether files seen in the editor leave the unseen count by themselves.
const MARK_SEEN_SETTING = "folderWatch.markSeenOnOpen";

// The only read of that setting, taken fresh each time so a change applies at once.
// It governs the unseen count alone: alerts are left out for files already had either way.
function marksSeenOnOpen(): boolean {
  return vscode.workspace.getConfiguration("saropaWorkspace").get<boolean>(MARK_SEEN_SETTING, true);
}

interface ArmedWatch {
  watcher: vscode.FileSystemWatcher;
  debounce?: NodeJS.Timeout;
}

// Runs both halves of the folder/file watch feature: the deferred startup scan that
// surfaces changes made while the window was closed, and the live FileSystemWatcher
// per enabled watch while it stays open. Disposable so every watcher and pending
// timer is torn down on deactivation.
export class FolderWatchEngine implements vscode.Disposable {
  // Live watchers keyed by watch id, so a store change re-arms only what changed.
  private readonly armed = new Map<string, ArmedWatch>();
  private readonly storeSub: vscode.Disposable;
  private readonly folderSub: vscode.Disposable;
  // Tab, visible-editor, window-focus and setting listeners that mark watched files as seen.
  private readonly openSubs: vscode.Disposable[];
  private startupTimer?: NodeJS.Timeout;
  private repoPollTimer?: NodeJS.Timeout;
  private disposed = false;

  // Last-fetched items for each repo watch, keyed by watch id. FolderSnapshot only
  // stores key->timestamp (for diffSnapshots), which loses the title/URL a toast or
  // a row click needs — this cache is where that detail lives between scans. In
  // memory only: a stale/empty cache after a reload just falls back to the repo's
  // issues page (see repoIssuesUrl), never a crash.
  private readonly repoItemsCache = new Map<string, GitHubWatchItem[]>();

  // Repo watch ids with a seed fetch currently in flight — see seedRepoWatchIfNew.
  private readonly seedingRepoIds = new Set<string>();

  // Last scan failure per repo watch (e.g. "403 Forbidden" when GitHub rate-limits
  // the poll, with the reset time when GitHub gave one). The output channel keeps the
  // full log, but the HubGrid panel needs the failure as data so it can show a banner
  // naming the repo. Cleared on the next successful scan so a recovered repo stops
  // showing the banner. In memory only, like repoItemsCache.
  private readonly repoScanErrors = new Map<string, RepoScanError>();

  // Fires after every repo-watch scan settles (success or failure), so the HubGrid
  // panel repaints from the fresh cache without polling on its own timer.
  private readonly _onDidScanRepo = new vscode.EventEmitter<void>();
  readonly onDidScanRepo = this._onDidScanRepo.event;

  constructor(
    private readonly store: FolderWatchStore,
    private readonly output: vscode.OutputChannel
  ) {
    // Re-arm live watchers whenever the watch list changes (add/remove/toggle).
    this.storeSub = store.onDidChange(() => this.reconcileWatchers());
    // The set of projects open in this window decides which watches alert here
    // (watchAlertsIn). When a folder is added/removed, a watch can move in or out
    // of scope, so rescan: this re-arms live watchers AND surfaces files that landed
    // in a newly-in-scope watch while it was not being watched here.
    this.folderSub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (!this.disposed) {
        void this.scanAllEnabled();
      }
    });
    // Opening or viewing a watched file takes it out of the unseen count. Activating or
    // saving a tab raises a tab change; editors count as well as tabs; and a changed
    // file on screen is only seen once the window gets the focus.
    const onOpened = (): void => void this.clearOpenedUnseen();
    this.openSubs = [
      vscode.window.tabGroups.onDidChangeTabs(onOpened),
      vscode.window.onDidChangeVisibleTextEditors(onOpened),
      vscode.window.onDidChangeWindowState(onOpened),
      // Turning the setting back on applies to what is on screen now, without waiting
      // for the next tab or focus event.
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration(`saropaWorkspace.${MARK_SEEN_SETTING}`)) {
          onOpened();
        }
      }),
    ];
    this.scheduleRepoPoll();
  }

  // Mark every unseen file this window has seen: a new file once it is open, a changed
  // one only once it is visible (see seenInWindow), so a background or restored tab
  // never clears a pending change. Covers all the given watches, including disabled or
  // out-of-scope ones. Reads no files. Repo watches are skipped: their unseen entries
  // are issue/PR keys, not paths. Never rejects: nothing awaits an event handler, and a
  // scan must still raise its alert when this bookkeeping fails.
  private async clearOpenedUnseen(watches = this.store.list()): Promise<void> {
    // Gathered only if something is unseen (tab events are frequent) and dropped
    // across every await, since the tabs can change while a write is pending.
    let files: WindowFiles | undefined;
    for (const watch of watches) {
      // Checked per watch, so turning the setting off also stops a pass in progress.
      if (!marksSeenOnOpen()) {
        return;
      }
      let cleared: string[] = [];
      // Per watch, so one failed write does not leave the other watches uncleared.
      try {
        const unseen = watchKind(watch) === "repo" ? [] : this.store.getUnseen(watch.id);
        if (unseen.length === 0) {
          continue;
        }
        files ??= windowFiles();
        const isNew = new Set(this.store.getUnseenNew(watch.id));
        const seen = seenInWindow(
          watch,
          { added: unseen.filter((e) => isNew.has(e)), changed: unseen.filter((e) => !isNew.has(e)) },
          files
        );
        cleared = [...seen.added, ...seen.changed];
        if (cleared.length === 0) {
          continue;
        }
        files = undefined;
        await this.store.markSeenMany(watch.id, cleared);
        // Logged after the write, so a line never claims a clear that failed.
        this.logFiles("folderWatch.openCleared", watch, cleared);
      } catch (err) {
        // Names the files: a failed save can leave them already gone from the count
        // in memory, where no later line would mention them.
        this.output.appendLine(
          l10n("folderWatch.markSeenError", {
            label: this.nameOf(watch),
            files: cleared.map((e) => deltaUri(watch, e).fsPath).join(", "),
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    }
  }

  // One output-channel line per file, naming it and the watch: these happen without
  // any other sign, so the log is where a missing alert or count can be explained.
  private logFiles(key: string, watch: FolderWatch, entries: string[]): void {
    for (const entry of entries) {
      this.output.appendLine(
        l10n(key, { file: deltaUri(watch, entry).fsPath, label: this.nameOf(watch) })
      );
    }
  }

  // The items fetched for a repo watch on its most recent scan (this session only),
  // used by the row-click open action to deep-link to the newest unseen item.
  getCachedRepoItems(watchId: string): GitHubWatchItem[] {
    return this.repoItemsCache.get(watchId) ?? [];
  }

  // Whether any fetch for this repo watch has succeeded this session. getCachedRepoItems
  // answers [] both for "never fetched" and "nothing open", and the HubGrid panel must
  // not claim a repo has no open items before it has actually been read.
  hasPolledRepo(watchId: string): boolean {
    return this.repoItemsCache.has(watchId);
  }

  // The failure from a repo watch's most recent scan, or undefined when the last scan
  // succeeded (or none has run yet).
  getRepoScanError(watchId: string): RepoScanError | undefined {
    return this.repoScanErrors.get(watchId);
  }

  // Poll every in-scope repo watch now rather than waiting for the timer — the
  // HubGrid Refresh button. Resolves once all scans settle; never rejects, because
  // scanAndReport logs its own failures per watch.
  async refreshRepoWatches(): Promise<void> {
    await this.pollAllRepoWatches();
  }

  // Re-arms itself after every tick (rather than setInterval) so a config edit
  // changes the cadence starting from the NEXT tick instead of only after the
  // current interval finishes.
  private scheduleRepoPoll(): void {
    if (this.disposed) {
      return;
    }
    this.repoPollTimer = setTimeout(() => {
      // pollAllRepoWatches() itself never throws (see below), but wrap the call
      // too: a rejection reaching `finally` would still surface as an unhandled
      // promise rejection (finally re-throws, it doesn't swallow), which would
      // silently break the self-rescheduling chain — the timer is only re-armed
      // in `finally`, so one unlogged failure would stop polling forever.
      void this.pollAllRepoWatches()
        .catch((err) => {
          this.output.appendLine(
            l10n("github.pollError", {
              error: err instanceof Error ? err.message : String(err),
            })
          );
        })
        .finally(() => this.scheduleRepoPoll());
    }, repoPollIntervalMs());
  }

  private async pollAllRepoWatches(): Promise<void> {
    const folders = this.folderPaths();
    const due = this.store
      .list()
      .filter(
        (watch) =>
          !this.disposed &&
          watchKind(watch) === "repo" &&
          watch.enabled &&
          watchAlertsIn(watch, folders)
      );
    // Each repo watch's scan is a fully independent fetch (separate API base URL,
    // its own id-keyed baseline/cache entries) — run them concurrently rather than
    // one full poll-and-diff cycle at a time, so N watched repos cost one round
    // trip's latency instead of N. scanAndReport already catches and logs its own
    // scan errors (per-watch, via this.output), so one repo's failure never aborts
    // the others, with or without Promise.all.
    await Promise.all(due.map((watch) => this.scanAndReport(watch, false)));
  }

  // The current window's workspace folders as fsPaths — the input to the per-project
  // alert gate. Empty in a window with no folder open.
  private folderPaths(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  }

  // Arm a deferred startup scan: seeds a baseline silently the first time a watch is
  // seen, and diffs against the cache on every subsequent open so files written
  // while the window was closed surface now. Deferred via a timer so it never does
  // file IO in the activation path; the live watchers are armed once the scan ends.
  runStartupScan(): void {
    if (this.disposed) {
      return;
    }
    this.startupTimer = setTimeout(() => {
      this.startupTimer = undefined;
      // Tabs restored with the window raise no open event, so files left unseen by an
      // earlier session are checked once here, deferred along with the scan.
      void this.clearOpenedUnseen();
      void this.scanAllEnabled();
    }, STARTUP_SCAN_DELAY_MS);
  }

  private async scanAllEnabled(): Promise<void> {
    const folders = this.folderPaths();
    for (const watch of this.store.list()) {
      // Skip watches not opted into this project — they alert in their own
      // window(s), never here (the "blasted every project" fix).
      if (!watch.enabled || this.disposed || !watchAlertsIn(watch, folders)) {
        continue;
      }
      await this.scanAndReport(watch, true);
    }
    this.reconcileWatchers();
  }

  // Arm a live FileSystemWatcher for every enabled folder watch and drop watchers
  // for watches that were removed or disabled. A repo watch has no live event
  // source (see repoPollTimer) — it only needs its baseline seeded on first sight,
  // which seedRepoWatchIfNew handles without creating a FileSystemWatcher.
  // Idempotent, so it is safe to call on every store change and once after the
  // startup scan.
  private reconcileWatchers(): void {
    if (this.disposed) {
      return;
    }
    // Only arm live watchers for watches enabled AND opted into this project; an
    // out-of-scope watch must do nothing in this window (no scan, no toast).
    const folders = this.folderPaths();
    const enabled = new Map(
      this.store
        .list()
        .filter((w) => w.enabled && watchAlertsIn(w, folders))
        .map((w) => [w.id, w])
    );
    // Drop watchers no longer wanted.
    for (const [id, armed] of this.armed) {
      if (!enabled.has(id)) {
        this.disarm(id, armed);
      }
    }
    // Drop repo-watch item caches no longer wanted. A repo watch never enters
    // `this.armed` (no FileSystemWatcher — see the seed/arm split below), so the
    // disarm() loop above can never reach it; without this, removing, disabling, or
    // scoping a repo watch out of this window left its cached issue/PR titles+URLs
    // in `repoItemsCache` for the rest of the extension host's session — the exact
    // leak this method's folder-watch half already prevents via disarm().
    for (const id of this.repoItemsCache.keys()) {
      const watch = enabled.get(id);
      if (!watch || watchKind(watch) !== "repo") {
        this.repoItemsCache.delete(id);
      }
    }
    // A removed watch must not leave a stale banner. Swept from its own map, not from the cache
    // loop above: a scan that FAILED records an error but never fills the item cache, so an
    // error-only watch was unreachable there and its banner survived the watch's removal.
    for (const id of this.repoScanErrors.keys()) {
      const watch = enabled.get(id);
      if (!watch || watchKind(watch) !== "repo") {
        this.repoScanErrors.delete(id);
      }
    }
    // Arm watchers (or seed baselines) newly wanted.
    for (const [id, watch] of enabled) {
      if (watchKind(watch) === "repo") {
        this.seedRepoWatchIfNew(watch);
      } else if (!this.armed.has(id)) {
        this.arm(watch);
      }
    }
  }

  // Mirrors the tail of arm(): a repo watch added mid-session has no cached
  // baseline yet, so seed it silently on first sight rather than waiting for the
  // next poll tick to announce every currently-open issue/PR as new.
  //
  // `seedingRepoIds` guards against a re-entrant duplicate: reconcileWatchers()
  // (which calls this) reruns on every store change, but the seed fetch it
  // triggers is async and only writes the baseline (the signal this checks) once
  // it resolves. Two store mutations landing back-to-back while a watch's first
  // seed is still in flight — e.g. adding two repo watches at once, or a quick
  // enable/disable toggle — would otherwise each see "no baseline yet" and fire
  // their own concurrent fetch pair for the same repo.
  private seedRepoWatchIfNew(watch: FolderWatch): void {
    if (this.store.getBaseline(watch.id) === undefined && !this.seedingRepoIds.has(watch.id)) {
      this.seedingRepoIds.add(watch.id);
      void this.scanAndReport(watch, false).finally(() =>
        this.seedingRepoIds.delete(watch.id)
      );
    }
  }

  private arm(watch: FolderWatch): void {
    const targetUri = vscode.Uri.file(watch.target);
    // A folder watch globs within the folder; a file watch pins to the single
    // basename in its parent directory. RelativePattern receives .git-excluded
    // events too (the global files.watcherExclude governs only the default
    // watcher), which is why an explicit watch can still see those paths.
    const pattern = watch.isFile
      ? new vscode.RelativePattern(
          vscode.Uri.file(path.dirname(watch.target)),
          path.basename(watch.target)
        )
      : new vscode.RelativePattern(targetUri, watch.glob ?? "**/*");
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const armed: ArmedWatch = { watcher };
    const onEvent = (): void => this.schedule(watch.id);
    watcher.onDidCreate(onEvent);
    watcher.onDidChange(onEvent);
    // A delete shifts the baseline (so a re-created file reads as new again);
    // rescan on delete to keep the cache honest, but the rescan toasts nothing for
    // a pure removal because diffSnapshots never reports deletions.
    watcher.onDidDelete(onEvent);
    this.armed.set(watch.id, armed);

    // A watch added mid-session has no cached baseline yet (only the startup scan
    // seeds, and it ran before this watch existed). Seed it now so the FIRST file
    // that lands after the watch is created is detected — without this, that first
    // arrival would be consumed silently to establish the baseline. scanAndReport
    // seeds without toasting when there is no baseline, so this announces nothing.
    if (this.store.getBaseline(watch.id) === undefined) {
      void this.scanAndReport(watch, false);
    }
  }

  // Debounce a watch's events, then rescan-and-report. Re-reads the watch from the
  // store at fire time so a label/mode edit between the event and the fire is honored.
  private schedule(id: string): void {
    const armed = this.armed.get(id);
    if (!armed) {
      return;
    }
    if (armed.debounce) {
      clearTimeout(armed.debounce);
    }
    armed.debounce = setTimeout(() => {
      armed.debounce = undefined;
      const watch = this.store.find(id);
      if (
        watch &&
        watch.enabled &&
        !this.disposed &&
        watchAlertsIn(watch, this.folderPaths())
      ) {
        void this.scanAndReport(watch, false);
      }
    }, DEBOUNCE_MS);
  }

  // Scan the target, diff against the cached baseline, toast the delta, and re-cache.
  // `isStartup` only changes the wording of the toast (closed-window arrivals vs a
  // live change); the seed-silently-on-first-scan behavior applies to both so a
  // brand-new watch never announces its entire existing contents.
  private async scanAndReport(
    watch: FolderWatch,
    isStartup: boolean
  ): Promise<void> {
    let current: FolderSnapshot;
    try {
      current = await this.scanTarget(watch);
    } catch (err) {
      // An unreadable/removed target is logged, not toasted: a watch whose folder
      // was deleted must not nag on every event. The baseline is left intact so the
      // folder reappearing diffs against what was last seen.
      const error = err instanceof Error ? err.message : String(err);
      this.output.appendLine(
        l10n("folderWatch.scanError", { label: this.nameOf(watch), error })
      );
      if (watchKind(watch) === "repo") {
        // Only a GitHub refusal knows a reset time; a network or slug error has none.
        const resetAt = err instanceof GitHubRequestError ? err.resetAt : undefined;
        this.repoScanErrors.set(watch.id, { message: error, resetAt });
        this._onDidScanRepo.fire();
      }
      return;
    }
    if (watchKind(watch) === "repo") {
      this.repoScanErrors.delete(watch.id);
    }

    const baseline = this.store.getBaseline(watch.id);
    if (baseline === undefined) {
      // First time this watch is scanned: remember the contents as the baseline
      // without announcing them. Diffing against an empty baseline would report
      // every existing file as "new".
      await this.store.setBaseline(watch.id, current);
      this.announceRepoScan(watch);
      return;
    }

    const delta = diffSnapshots(baseline, current, watch.mode);
    await this.store.setBaseline(watch.id, current);
    this.announceRepoScan(watch);
    if (!isEmptyDelta(delta)) {
      // Record the detected files as unseen — this drives the per-row counter and
      // the activity-bar total until the user opens the watch — then toast the live
      // alert. The badge persists after the toast is dismissed; the toast is the
      // momentary nudge, the counter is the standing "you have N new files" cue.
      await this.store.addUnseen(watch.id, [...delta.added, ...delta.changed], delta.added);
      // A file already open or visible raises no further event, so it is cleared right away.
      await this.clearOpenedUnseen([watch]);
      // A muted watch still detects and counts (above); only the interruption is
      // skipped until the mute expires. Read from the store, not the `watch` captured
      // before the scan, so a mute set while the scan ran is honored.
      const fresh = this.store.find(watch.id) ?? watch;
      if (!isWatchMuted(fresh, Date.now())) {
        void this.toast(watch, delta, isStartup);
      }
    }
  }

  // Tell the HubGrid panel a repo watch's cache is fresh. Folder watches have no
  // cache the panel reads, so they stay silent.
  private announceRepoScan(watch: FolderWatch): void {
    if (watchKind(watch) === "repo") {
      this._onDidScanRepo.fire();
    }
  }

  private async scanTarget(watch: FolderWatch): Promise<FolderSnapshot> {
    if (watchKind(watch) === "repo") {
      const { snapshot, items } = await scanRepoTarget(watch);
      this.repoItemsCache.set(watch.id, items);
      return snapshot;
    }
    return scanFolderTarget(watch, this.output);
  }

  private async toast(
    watch: FolderWatch,
    delta: FolderWatchDelta,
    isStartup: boolean
  ): Promise<void> {
    if (watchKind(watch) === "repo") {
      // Repo watches name the new issues/PRs by title, from the fetched-items cache.
      await toastRepoItems(delta, this.repoItemsCache.get(watch.id) ?? [], this.nameOf(watch));
      return;
    }
    // Filtered here, after the debounce and the scan, with no await before the toast
    // opens: a file opened right after it was created is then seen as open. The new
    // baseline is already saved, so a suppressed file is not announced again later.
    // A file opened from this point on is cleared from the count by the listeners.
    const unseen = this.store.getUnseen(watch.id);
    const isNew = new Set(this.store.getUnseenNew(watch.id));
    const named = withoutSeenFiles(watch, delta, new Set(unseen.filter((f) => !isNew.has(f))));
    // A file left out of the alert but still counted (marking as seen is off, the clear
    // failed, or its event has not run yet) has no "cleared" line, so the suppression
    // is logged itself.
    const shown = new Set([...named.added, ...named.changed]);
    const counted = new Set(unseen);
    this.logFiles(
      "folderWatch.openSuppressed",
      watch,
      [...delta.added, ...delta.changed].filter((f) => !shown.has(f) && counted.has(f))
    );
    if (isEmptyDelta(named)) {
      return;
    }
    const outcome = await toastFolderDelta(watch, named, isStartup, this.nameOf(watch));
    if (outcome === "dismiss") {
      // Mark only the files this toast named as seen (not clearUnseen for the whole
      // watch), so files detected by a later scan while the toast was open stay counted.
      await this.store.markSeenMany(watch.id, [...named.added, ...named.changed]);
    } else if (outcome === "mute") {
      const until = Date.now() + WATCH_MUTE_MS;
      await this.store.update(watch.id, { mutedUntil: until });
      // The mute is invisible by itself, so state the outcome and when it ends.
      void vscode.window.showInformationMessage(
        l10n("folderWatch.mutedUntil", {
          label: this.nameOf(watch),
          time: new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        })
      );
    }
  }

  private nameOf(watch: FolderWatch): string {
    return watchDisplayName(watch);
  }

  private disarm(id: string, armed: ArmedWatch): void {
    if (armed.debounce) {
      clearTimeout(armed.debounce);
    }
    armed.watcher.dispose();
    this.armed.delete(id);
    // repoItemsCache cleanup for a removed/disabled/out-of-scope repo watch happens
    // in reconcileWatchers(), not here — a repo watch has no FileSystemWatcher, so
    // it never reaches disarm() (see reconcileWatchers's arm/seed split below).
  }

  dispose(): void {
    this.disposed = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
    }
    if (this.repoPollTimer) {
      clearTimeout(this.repoPollTimer);
    }
    this.storeSub.dispose();
    this.folderSub.dispose();
    for (const sub of this.openSubs) {
      sub.dispose();
    }
    this._onDidScanRepo.dispose();
    for (const [id, armed] of [...this.armed]) {
      this.disarm(id, armed);
    }
  }
}
