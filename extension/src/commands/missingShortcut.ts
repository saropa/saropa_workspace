import * as vscode from "vscode";
import * as path from "path";
import { ShortcutStore } from "../model/shortcutStore";
import { Shortcut } from "../model/shortcut";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { globalStoredPath, parseGlobalPath } from "../model/shortcutPaths";
import { isCaseInsensitiveFS, isPathWithinBase, relativeUriPath } from "../utils/pathCompare";
import { offerSiblingRepoint } from "./siblingRepoint";
import { oneOffExec, withOneOffExec } from "./retryOverrides";
import {
  excludeGlob,
  excludedDirsFor,
  fileNameGlob,
  isExcludedPath,
  isSameFileName,
  rankByCloseness,
  toPosixPath,
} from "../utils/movedFileSearch";
import { l10n } from "../i18n/l10n";

// The one place a shortcut's missing file is reported, shared by open, peek, run and
// the file operations, with the recovery paths: search the project for the moved file,
// pick it by hand, remove the shortcut, or open the folder it used to live in.

// Upper bound on same-named files collected per folder. The editor applies it before
// anything is ranked, so it sits far above any real count (a truncated set can lack the
// nearest file), and reaching it is reported. It only guards against an unbounded picker.
const MAX_MATCHES = 5000;

// How many ranked matches the pick list shows. Past this a list is not readable, and the
// nearest ones are the plausible answers; the rest stay reachable by picking by hand.
const PICK_LIMIT = 200;

/** What the caller knows about the failed action. */
export interface MissingFileContext {
  /** The resolved target; absent when the stored path cannot be resolved at all. */
  readonly uri?: vscode.Uri;
  /** Repeats the action that found the file missing, against the re-pointed shortcut. */
  readonly retry?: (updated: Shortcut) => Promise<void>;
}

// A search hit: the URI to save, the text shown for it (what gets stored), and the
// decoded path it is ranked on (a remote URI string is percent-encoded when shown).
interface Match {
  readonly uri: vscode.Uri;
  readonly shown: string;
  readonly ranked: string;
}

// What one search produced; `capped` means a folder hit the limit, so the list may be partial.
interface SearchResult {
  readonly matches: Match[];
  readonly capped: boolean;
}

// Whether a file exists on disk right now. The store's cached missing-set flags the
// shortcut in the tree, but a click re-checks authoritatively here so a file restored
// since the last refresh still opens without a stale "missing" verdict.
export async function fileExists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

// The one way an action gets a shortcut's file: resolved AND present on disk, else the
// recovery prompt is shown and undefined returns. `retry` repeats the calling action
// once the shortcut is re-pointed. A new action must use this rather than resolveUri
// (a test enforces the list of files that call resolveUri directly).
export async function existingFileUri(
  store: ShortcutStore,
  shortcut: Shortcut,
  retry: (updated: Shortcut) => Promise<void>
): Promise<vscode.Uri | undefined> {
  const uri = store.resolveUri(shortcut);
  if (uri && (await fileExists(uri))) {
    return uri;
  }
  await handleMissingFile(store, shortcut, { uri, retry });
  return undefined;
}

// Name the shortcut whose file is gone and offer the next steps. The shortcut is never
// auto-removed or auto-re-pointed: a deletion is often transient (a branch switch, a
// regenerated artifact), and project shortcuts are shared via the repo.
export async function handleMissingFile(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext = {}
): Promise<void> {
  const uri = context.uri;
  if (!uri) {
    // No owning workspace folder: there is nowhere to search and no place a new path
    // could be saved, so only the fact is reported. Not awaited, nothing follows it.
    void vscode.window.showWarningMessage(l10n("pin.missingFile", { path: shortcut.path }));
    return;
  }
  // Wrapped before any prompt, while the stored run settings are still the ones the
  // handed shortcut was made from.
  const recovery: MissingFileContext = context.retry
    ? { ...context, retry: retryOnCurrent(store, shortcut, context.retry) }
    : context;
  const name = shortcutDisplayName(shortcut);
  const search = l10n("pin.missing.search");
  const relocate = l10n("pin.missing.relocate");
  const remove = l10n("pin.missing.unpin");
  const reveal = l10n("pin.missing.reveal");
  // Auto and recipe shortcuts are recomputed rather than stored, so a new path could
  // not be saved on them; they are offered neither the search nor Relocate.
  const stored = !shortcut.isAuto && !shortcut.isRecipe;
  const choice = await vscode.window.showWarningMessage(
    l10n("pin.missing.message", { name, path: shortcut.path }),
    ...(stored ? [search, relocate] : []),
    remove,
    reveal
  );
  if (choice === search) {
    await searchForMovedFile(store, shortcut, recovery);
  } else if (choice === relocate) {
    await relocateShortcut(store, shortcut, recovery);
  } else if (choice === remove) {
    // Per-shortcut tracking data is cleared by the store's onDidRemoveShortcut
    // subscriber, so no per-call-site cleanup is needed here.
    await store.removeShortcut(shortcut);
    vscode.window.showInformationMessage(l10n("pin.removed", { name }));
  } else if (choice === reveal) {
    // Reveal the parent folder: revealFileInOS on a non-existent path is unreliable.
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.joinPath(uri, ".."));
  }
}

// Try Again starts from the shortcut as stored at the time of the click, so an edit
// made while a prompt waited is kept and a retry that saves cannot write old settings
// back. Only what the caller changed for this one run is laid over it.
function retryOnCurrent(
  store: ShortcutStore,
  handed: Shortcut,
  retry: (updated: Shortcut) => Promise<void>
): (updated: Shortcut) => Promise<void> {
  const oneOff = oneOffExec(handed.exec, store.findShortcut(handed.id)?.exec);
  return async () => {
    await store.settled();
    const current = store.findShortcut(handed.id);
    if (!current) {
      const name = shortcutDisplayName(handed);
      vscode.window.showWarningMessage(l10n("pin.retry.gone", { name }));
      return;
    }
    await retry(withOneOffExec(current, oneOff));
  };
}

// The folders to search. A project shortcut only ever looks in its own folder, since
// its stored path cannot reach another. A global shortcut has no folder of its own:
// use the open folder its old path was under, else every open folder.
function searchFolders(
  store: ShortcutStore,
  shortcut: Shortcut
): readonly vscode.WorkspaceFolder[] {
  if (shortcut.scope === "project") {
    const own = store.folderOf(shortcut);
    return own ? [own] : [];
  }
  const former = vscode.workspace.getWorkspaceFolder(parseGlobalPath(shortcut.path));
  return former ? [former] : vscode.workspace.workspaceFolders ?? [];
}

// The stored path in comparable form: forward slashes, and percent-decoded for a global
// shortcut, whose remote target is stored as an encoded URI string. A project path is
// plain text already, so a literal "%" in it is left alone.
function oldPathOf(shortcut: Shortcut): string {
  return shortcut.scope === "global"
    ? parseGlobalPath(shortcut.path).path
    : toPosixPath(shortcut.path);
}

// The files of this name under one folder that the shortcut could actually be saved to.
function matchesIn(
  folder: vscode.WorkspaceFolder,
  shortcut: Shortcut,
  found: readonly vscode.Uri[],
  excluded: readonly string[]
): Match[] {
  const ignoreCase = isCaseInsensitiveFS();
  const fileName = path.posix.basename(oldPathOf(shortcut));
  const global = shortcut.scope === "global";
  const matches: Match[] = [];
  for (const uri of found) {
    // With nested workspace folders the outer search also reaches the inner folder's
    // files, which the store refuses to save on an outer project shortcut.
    if (!global && vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() !== folder.uri.toString()) {
      continue;
    }
    const relative = relativeUriPath(folder.uri.path, uri.path);
    // The glob is wider than the name when it holds metacharacters, so re-check it.
    const sameName = isSameFileName(path.posix.basename(uri.path), fileName, ignoreCase);
    if (sameName && !isExcludedPath(relative, excluded)) {
      matches.push({
        uri,
        shown: global ? globalStoredPath(uri) : relative,
        ranked: global ? uri.path : relative,
      });
    }
  }
  return matches;
}

// A global path is absolute, so only the part below the searched folder says which
// build-style folders the file used to live in. A path outside the folder says
// nothing: its ancestors must not lift an exclusion inside it.
function pathBelow(folder: vscode.WorkspaceFolder, absolute: string): string {
  const base = folder.uri.path.replace(/\/+$/, "");
  return isPathWithinBase(absolute, base, "/") ? relativeUriPath(folder.uri.path, absolute) : "";
}

// Every file named like the missing one under the folders. A project match is shown
// folder-relative and a global one as the absolute path, in each case the exact text
// that gets saved.
async function findMatches(
  folders: readonly vscode.WorkspaceFolder[],
  shortcut: Shortcut,
  token: vscode.CancellationToken
): Promise<SearchResult> {
  const ignoreCase = isCaseInsensitiveFS();
  const oldPath = oldPathOf(shortcut);
  const glob = fileNameGlob(path.posix.basename(oldPath), ignoreCase);
  // Keyed by URI: nested workspace folders find the same file more than once.
  const unique = new Map<string, Match>();
  let capped = false;
  for (const folder of folders) {
    if (token.isCancellationRequested) {
      break;
    }
    const inFolder = shortcut.scope === "global" ? pathBelow(folder, oldPath) : oldPath;
    const excluded = excludedDirsFor(inFolder, ignoreCase);
    const found = await vscode.workspace.findFiles(
      new vscode.RelativePattern(folder, glob),
      excludeGlob(excluded),
      MAX_MATCHES,
      token
    );
    // A canceled findFiles may resolve with partial or no hits, or reject; neither is
    // trusted, because the caller checks the token before using any result.
    capped = capped || found.length >= MAX_MATCHES;
    for (const match of matchesIn(folder, shortcut, found, excluded)) {
      unique.set(match.uri.toString(), match);
    }
  }
  const matches = rankByCloseness(oldPath, [...unique.values()], (m) => m.ranked, ignoreCase);
  return { matches, capped };
}

// Run the search behind a cancellable notification. Undefined means there is no result
// to act on, and the reason (canceled or failed) has already been shown.
async function searchWithProgress(
  folders: readonly vscode.WorkspaceFolder[],
  shortcut: Shortcut,
  file: string
): Promise<SearchResult | undefined> {
  // Held outside the task so a search that rejects on cancel still reads as a cancel.
  let token: vscode.CancellationToken | undefined;
  try {
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: l10n("pin.search.progress", { file }),
        cancellable: true,
      },
      (_progress, cancel) => {
        token = cancel;
        return findMatches(folders, shortcut, cancel);
      }
    );
    if (!token?.isCancellationRequested) {
      return result;
    }
  } catch (err) {
    if (!token?.isCancellationRequested) {
      const error = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(l10n("pin.search.failed", { file, error }));
      return undefined;
    }
  }
  // A canceled search returns partial hits, which must not be offered as the answer.
  reportUnchanged(shortcut);
  return undefined;
}

// Search by file name, then let the user confirm (one hit) or choose (several). Every
// branch ends in a visible message, including backing out.
async function searchForMovedFile(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext
): Promise<void> {
  const name = shortcutDisplayName(shortcut);
  const file = path.posix.basename(oldPathOf(shortcut)) || shortcut.path;
  const folders = searchFolders(store, shortcut);
  if (folders.length === 0) {
    await offerBrowse(store, shortcut, context, l10n("pin.search.noFolder", { file }));
    return;
  }
  const result = await searchWithProgress(folders, shortcut, file);
  if (!result) {
    return;
  }
  const { matches, capped } = result;
  if (capped) {
    // Not awaited: it accompanies whichever choice follows rather than gating it.
    void vscode.window.showWarningMessage(l10n("pin.search.capped", { file, limit: MAX_MATCHES }));
  }
  if (matches.length === 0) {
    await offerBrowse(store, shortcut, context, l10n("pin.search.none", { file, name }));
  } else if (matches.length === 1) {
    await confirmSingleMatch(store, shortcut, context, matches[0]);
  } else {
    await pickMatch(store, shortcut, context, matches);
  }
}

// Nothing to choose from: say why and leave the by-hand picker one click away.
// Dismissing it is backing out, so it reports that nothing changed.
async function offerBrowse(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext,
  message: string
): Promise<void> {
  const browse = l10n("pin.missing.relocate");
  if ((await vscode.window.showWarningMessage(message, browse)) === browse) {
    await relocateShortcut(store, shortcut, context);
  } else {
    reportUnchanged(shortcut);
  }
}

// A lone hit is still confirmed: a same-named file is not proof it is the same file.
async function confirmSingleMatch(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext,
  match: Match
): Promise<void> {
  const name = shortcutDisplayName(shortcut);
  const save = l10n("pin.search.save");
  const browse = l10n("pin.missing.relocate");
  const choice = await vscode.window.showInformationMessage(
    l10n("pin.search.found", { path: match.shown, name }),
    save,
    browse
  );
  if (choice === save) {
    await saveNewPath(store, shortcut, context, match.uri);
  } else if (choice === browse) {
    await relocateShortcut(store, shortcut, context);
  } else {
    reportUnchanged(shortcut);
  }
}

// One row of the match list; a row without a uri is the "pick by hand" entry.
interface MatchItem extends vscode.QuickPickItem {
  readonly uri?: vscode.Uri;
}

// The ranked matches as rows, cut to the limit. A cut list ends with a by-hand entry that
// typing cannot filter away, since the wanted file may be one of those not shown.
function matchItems(matches: readonly Match[]): MatchItem[] {
  const items: MatchItem[] = matches.slice(0, PICK_LIMIT).map((m) => ({ label: m.shown, uri: m.uri }));
  if (matches.length > PICK_LIMIT) {
    items.push({ label: l10n("pin.missing.relocate"), alwaysShow: true });
  }
  return items;
}

// Several hits: nearest to the old location first.
async function pickMatch(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext,
  matches: readonly Match[]
): Promise<void> {
  // The placeholder says when the list was cut, naming both numbers.
  const placeHolder =
    matches.length > PICK_LIMIT
      ? l10n("pin.search.pickCapped", { shown: PICK_LIMIT, total: matches.length, path: shortcut.path })
      : l10n("pin.search.pickPlaceholder", { path: shortcut.path });
  const picked = await vscode.window.showQuickPick(matchItems(matches), {
    title: l10n("pin.missing.relocateTitle", { name: shortcutDisplayName(shortcut) }),
    placeHolder,
  });
  if (!picked) {
    reportUnchanged(shortcut);
  } else if (picked.uri) {
    await saveNewPath(store, shortcut, context, picked.uri);
  } else {
    await relocateShortcut(store, shortcut, context);
  }
}

// Backing out of a search still ends visibly, naming what the shortcut keeps.
function reportUnchanged(shortcut: Shortcut): void {
  vscode.window.showInformationMessage(
    l10n("pin.search.kept", { name: shortcutDisplayName(shortcut), path: shortcut.path })
  );
}

// Re-point a shortcut at a file the user picks by hand. The shortcut keeps its id, run
// config, schedule and icon; only its path changes.
async function relocateShortcut(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext
): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: l10n("pin.missing.relocateOpenLabel"),
    title: l10n("pin.missing.relocateTitle", { name: shortcutDisplayName(shortcut) }),
  });
  if (picked && picked.length > 0) {
    await saveNewPath(store, shortcut, context, picked[0]);
  } else {
    // Closing the file dialog is backing out, which is reported like any other.
    reportUnchanged(shortcut);
  }
}

// Write the new location through the store (which keeps the folder-relative or global
// storage style), then offer to repeat the action that failed and, separately, to
// re-point other shortcuts whose files moved the same way.
async function saveNewPath(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext,
  target: vscode.Uri
): Promise<void> {
  const name = shortcutDisplayName(shortcut);
  let saved: boolean;
  try {
    saved = await store.updateShortcutPath(shortcut, target);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(l10n("pin.search.saveFailed", { name, error }));
    return;
  }
  if (!saved) {
    reportRefusedSave(store, shortcut, target);
    return;
  }
  // The retry toast is raised first and neither offer waits on the other, so the second
  // offer cannot hide or hold back Try Again.
  const again = offerRetry(store, shortcut, context);
  const others = context.uri
    ? offerSiblingRepoint(store, shortcut, { from: context.uri, to: target })
    : undefined;
  await Promise.all([again, others]);
}

// Confirm the saved path by name and offer to repeat the failed action.
async function offerRetry(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext
): Promise<void> {
  const name = shortcutDisplayName(shortcut);
  // Re-read: the store replaces its shortcut objects on refresh, so the old one still
  // carries the dead path. The lookup is by id, which is generated at random and treated
  // as unique across both scopes; nothing enforces that on a hand-edited project file.
  const updated = store.findShortcut(shortcut.id) ?? shortcut;
  const retry = context.retry ? l10n("pin.missing.retry") : undefined;
  const choice = await vscode.window.showInformationMessage(
    l10n("pin.relocated", { name, file: updated.path }),
    ...(retry ? [retry] : [])
  );
  if (retry && choice === retry) {
    // The retry re-reads the shortcut itself (see retryOnCurrent).
    await context.retry?.(updated);
  }
}

// The store returns false both for a project path outside its folder and for a shortcut
// that no longer has a stored entry (removed while a prompt was open); name the real one.
function reportRefusedSave(store: ShortcutStore, shortcut: Shortcut, target: vscode.Uri): void {
  const name = shortcutDisplayName(shortcut);
  const folder = store.findShortcut(shortcut.id) ? store.folderOf(shortcut) : undefined;
  const outside =
    shortcut.scope === "project" &&
    folder !== undefined &&
    vscode.workspace.getWorkspaceFolder(target)?.uri.toString() !== folder.uri.toString();
  vscode.window.showWarningMessage(
    l10n(outside ? "pin.relocateOutsideFolder" : "pin.search.gone", { name })
  );
}
