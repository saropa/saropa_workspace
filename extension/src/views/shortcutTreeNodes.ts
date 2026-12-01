import * as vscode from "vscode";
import { Shortcut, shortcutKind } from "../model/shortcut";
import { ShortcutStore } from "../model/shortcutStore";
import { processRegistry } from "../exec/processRegistry";
import { runStatusRegistry } from "../exec/runStatus";
import { ScheduleError, scheduleErrors } from "../exec/scheduleErrors";
import { scheduleKey } from "../exec/schedulerFire";
import { shortcutBadges } from "../exec/shortcutBadges";
import { metricBadges, MetricTarget } from "../exec/metricBadges";
import { dependencyState } from "../exec/dependencies";
import { telemetry, RunRecord } from "../exec/telemetry";
import { tappedShortcuts } from "../model/tappedShortcuts";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { ShortcutTreeItem } from "./shortcutTreeItem";

// The per-shortcut tree-row constructors and the data each row reads (run state,
// badges, metric, dependency lock, recent history). Split out of pinsTreeProvider so
// the provider keeps the tree shape (roots / groups / children, filtering, reveal) and
// these stateless builders — which need only the store plus the module-level run /
// badge / telemetry singletons — live on their own.

// The owning folder's name for a project shortcut when 2+ workspace folders are
// open, so the row and hover disambiguate which config file owns the shortcut.
// Returns undefined for global shortcuts or single-folder workspaces (no ambiguity).
function owningFolderName(
  store: ShortcutStore,
  shortcut: Shortcut
): string | undefined {
  if (shortcut.scope !== "project") {
    return undefined;
  }
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length < 2) {
    return undefined;
  }
  return store.folderOf(shortcut)?.name;
}

// A row's position among the copies of a shared id, or undefined when its id is its own.
// Auto and recipe shortcuts are never counted as shared (see isSharedId).
function sharedCopyOf(store: ShortcutStore, shortcut: Shortcut): number | undefined {
  if (shortcut.isAuto || shortcut.isRecipe || !store.isSharedId(shortcut.id)) {
    return undefined;
  }
  return [...store.getProjectShortcuts(), ...store.getGlobalShortcuts()]
    .filter((p) => p.id === shortcut.id && !p.isAuto && !p.isRecipe)
    .indexOf(shortcut);
}

// The owning folder's URI for an auto or recipe row whose id another row repeats (two
// same-named folders), so each tree id stays unique without marking the row as shared.
export function treeIdFolder(store: ShortcutStore, shortcut: Shortcut): string | undefined {
  if (!shortcut.isAuto && !shortcut.isRecipe) {
    return undefined;
  }
  const repeated = store.getProjectShortcuts().filter((p) => p.id === shortcut.id).length > 1;
  return repeated ? store.folderOf(shortcut)?.uri.toString() : undefined;
}

// Looked up only for a scheduled shortcut; no other row can have one.
function scheduleError(store: ShortcutStore, shortcut: Shortcut): ScheduleError | undefined {
  return shortcut.schedule ? scheduleErrors.get(scheduleKey(store, shortcut)) : undefined;
}

/** Builds the tree row for a shortcut, gathering its live state (running, last run, missing file, lock, badges, untapped, owning folder) from the store and registries. */
export function buildShortcutItem(
  store: ShortcutStore,
  shortcut: Shortcut
): ShortcutTreeItem {
  return new ShortcutTreeItem({
    shortcut,
    resolvedUri: store.resolveUri(shortcut),
    isRunning: processRegistry.isRunning(shortcut.id),
    lastRun: runStatusRegistry.get(shortcut.id),
    isStopping: processRegistry.isStopping(shortcut.id),
    missing: store.isMissing(shortcut.id),
    runCount: runCount(shortcut.id),
    lockedBy: lockedBy(store, shortcut),
    sweepBadge: shortcutBadges.get(shortcut.id),
    previousBadge: shortcutBadges.previous(shortcut.id),
    metricBadge: metricBadges.get(shortcut.id),
    untapped: !tappedShortcuts.has(shortcut.id),
    shadowsAuto: store.shadowsAuto(shortcut.id),
    owningFolder: owningFolderName(store, shortcut),
    sharedCopy: sharedCopyOf(store, shortcut),
    idFolder: treeIdFolder(store, shortcut),
    scheduleError: scheduleError(store, shortcut),
  });
}

// A Recent-group entry: the same shortcut node, tagged with when/how it last ran.
export function buildRecentItem(
  store: ShortcutStore,
  shortcut: Shortcut,
  record: RunRecord
): ShortcutTreeItem {
  return new ShortcutTreeItem({
    shortcut,
    resolvedUri: store.resolveUri(shortcut),
    isRunning: processRegistry.isRunning(shortcut.id),
    lastRun: runStatusRegistry.get(shortcut.id),
    isStopping: processRegistry.isStopping(shortcut.id),
    recentInfo: { at: record.at, source: record.source, kind: record.kind },
    missing: store.isMissing(shortcut.id),
    runCount: runCount(shortcut.id),
    sharedCopy: sharedCopyOf(store, shortcut),
    scheduleError: scheduleError(store, shortcut),
  });
}

// The display name of a shortcut's unmet run prerequisite (WOW #13), or undefined when
// the shortcut is cleared to run. The provider repaints on runStatusRegistry changes,
// so a shortcut unlocks the moment its prerequisite succeeds.
export function lockedBy(
  store: ShortcutStore,
  shortcut: Shortcut
): string | undefined {
  const { pendingDependencyId } = dependencyState(shortcut, (id) =>
    store.findShortcut(id)
  );
  if (!pendingDependencyId) {
    return undefined;
  }
  const dep = store.findShortcut(pendingDependencyId);
  return dep
    ? shortcutDisplayName(dep)
    : pendingDependencyId;
}

// The lifetime run count to surface in a shortcut's tooltip — zero when telemetry is
// disabled, so a turned-off user sees no count (the data is left in place until
// they reset it, but it is not displayed).
export function runCount(pinId: string): number {
  return telemetry.enabled() ? telemetry.count(pinId) : 0;
}

// The recent run records that still resolve to a live shortcut (a removed/deleted
// shortcut is skipped, matching the palette). Empty when telemetry is disabled.
export function recentEntries(
  store: ShortcutStore
): { shortcut: Shortcut; record: RunRecord }[] {
  if (!telemetry.enabled()) {
    return [];
  }
  return telemetry
    .recent()
    .map((record) => {
      const shortcut = store.findShortcut(record.pinId);
      return shortcut ? { shortcut, record } : undefined;
    })
    .filter(
      (e): e is { shortcut: Shortcut; record: RunRecord } => e !== undefined
    );
}

// Reconcile the metric engine's file watchers (#24) against the current set of
// metric'd file shortcuts across both scopes. Only a file shortcut that carries a
// metric and resolves to a concrete URI is watched, so a workspace with no metric'd
// shortcuts arms no watchers at all. Cheap and idempotent: the engine keeps an
// unchanged target's live watcher untouched, so calling this on every store change
// costs nothing in the steady state.
export function syncMetrics(store: ShortcutStore): void {
  const targets: MetricTarget[] = [];
  for (const shortcut of [
    ...store.getProjectShortcuts(),
    ...store.getGlobalShortcuts(),
  ]) {
    if (!shortcut.metric || shortcutKind(shortcut) !== "file") {
      continue;
    }
    const uri = store.resolveUri(shortcut);
    if (!uri) {
      continue;
    }
    targets.push({
      pinId: shortcut.id,
      name: shortcutDisplayName(shortcut),
      uri,
      metric: shortcut.metric,
    });
  }
  metricBadges.track(targets);
}
