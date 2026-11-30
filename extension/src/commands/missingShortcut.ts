import * as vscode from "vscode";
import * as path from "path";
import { ShortcutStore } from "../model/shortcutStore";
import { Shortcut } from "../model/shortcut";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { globalStoredPath, parseGlobalPath } from "../model/shortcutPaths";
import { isCaseInsensitiveFS, relativeToBaseLoose } from "../utils/pathCompare";
import {
  SEARCH_EXCLUDE_GLOB,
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

// Upper bound on same-named files collected: far above any real choice list, and keeps
// a name like "index.ts" in a huge repo from building an unbounded picker.
const MAX_MATCHES = 500;

/** What the caller knows about the failed action. */
export interface MissingFileContext {
  /** The resolved target; absent when the stored path cannot be resolved at all. */
  readonly uri?: vscode.Uri;
  /** Repeats the action that found the file missing, against the re-pointed shortcut. */
  readonly retry?: (updated: Shortcut) => Promise<void>;
}

// A search hit: the URI to save and the text shown for it (and ranked on).
interface Match {
  readonly uri: vscode.Uri;
  readonly shown: string;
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
  const name = shortcutDisplayName(shortcut);
  const search = l10n("pin.missing.search");
  const relocate = l10n("pin.missing.relocate");
  const remove = l10n("pin.missing.unpin");
  const reveal = l10n("pin.missing.reveal");
  // Auto and recipe shortcuts are recomputed rather than stored, so a found path could
  // not be saved on them; they are not offered the search.
  const stored = !shortcut.isAuto && !shortcut.isRecipe;
  const choice = await vscode.window.showWarningMessage(
    l10n("pin.missing.message", { name, path: shortcut.path }),
    ...(stored ? [search] : []),
    relocate,
    remove,
    reveal
  );
  if (choice === search) {
    await searchForMovedFile(store, shortcut, context);
  } else if (choice === relocate) {
    await relocateShortcut(store, shortcut, context);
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

// Every file named like the missing one under the folders. A project match is shown
// folder-relative and a global one as the absolute path, in each case the exact text
// that gets saved.
async function findMatches(
  folders: readonly vscode.WorkspaceFolder[],
  shortcut: Shortcut,
  fileName: string
): Promise<Match[]> {
  const ignoreCase = isCaseInsensitiveFS();
  const matches: Match[] = [];
  for (const folder of folders) {
    const found = await vscode.workspace.findFiles(
      new vscode.RelativePattern(folder, fileNameGlob(fileName, ignoreCase)),
      SEARCH_EXCLUDE_GLOB,
      MAX_MATCHES
    );
    for (const uri of found) {
      const relative = toPosixPath(relativeToBaseLoose(uri.fsPath, folder.uri.fsPath)).replace(/^\/+/, "");
      // The glob is wider than the name when it holds metacharacters, so re-check it.
      const sameName = isSameFileName(path.basename(uri.fsPath), fileName, ignoreCase);
      if (sameName && !isExcludedPath(relative)) {
        matches.push({ uri, shown: shortcut.scope === "global" ? globalStoredPath(uri) : relative });
      }
    }
  }
  return rankByCloseness(shortcut.path, matches, (m) => m.shown, ignoreCase);
}

// Search by file name, then let the user confirm (one hit) or choose (several). Every
// branch ends in a visible message, including backing out.
async function searchForMovedFile(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext
): Promise<void> {
  const name = shortcutDisplayName(shortcut);
  const file = toPosixPath(shortcut.path).split("/").pop() ?? shortcut.path;
  const folders = searchFolders(store, shortcut);
  if (folders.length === 0) {
    await offerBrowse(store, shortcut, context, l10n("pin.search.noFolder", { file }));
    return;
  }
  let matches: Match[];
  try {
    matches = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: l10n("pin.search.progress", { file }) },
      () => findMatches(folders, shortcut, file)
    );
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(l10n("pin.search.failed", { file, error }));
    return;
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
async function offerBrowse(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext,
  message: string
): Promise<void> {
  const browse = l10n("pin.missing.relocate");
  if ((await vscode.window.showWarningMessage(message, browse)) === browse) {
    await relocateShortcut(store, shortcut, context);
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

// Several hits: nearest to the old location first.
async function pickMatch(
  store: ShortcutStore,
  shortcut: Shortcut,
  context: MissingFileContext,
  matches: readonly Match[]
): Promise<void> {
  const picked = await vscode.window.showQuickPick(
    matches.map((m) => ({ label: m.shown, uri: m.uri })),
    {
      title: l10n("pin.missing.relocateTitle", { name: shortcutDisplayName(shortcut) }),
      placeHolder: l10n("pin.search.pickPlaceholder", { path: shortcut.path }),
    }
  );
  if (picked) {
    await saveNewPath(store, shortcut, context, picked.uri);
  } else {
    reportUnchanged(shortcut);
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
  }
}

// Write the new location through the store (which keeps the folder-relative or global
// storage style) and offer to repeat the action that failed.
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
    // The store refuses a project shortcut pointed outside its workspace folder.
    vscode.window.showWarningMessage(l10n("pin.relocateOutsideFolder", { name }));
    return;
  }
  // Re-read: the store replaces its shortcut objects on refresh, so the old one still
  // carries the dead path.
  const updated = store.findShortcut(shortcut.id) ?? shortcut;
  const retry = context.retry ? l10n("pin.missing.retry") : undefined;
  const choice = await vscode.window.showInformationMessage(
    l10n("pin.relocated", { name, file: updated.path }),
    ...(retry ? [retry] : [])
  );
  if (retry && choice === retry) {
    await context.retry?.(updated);
  }
}
