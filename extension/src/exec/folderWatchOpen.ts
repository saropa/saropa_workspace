// Which watched files count as seen because of what this window has open. The one
// definition of "open", "visible" and the path comparison, shared by the alert filter
// and the unseen-count clearing so the two can never disagree about a file.
import * as vscode from "vscode";
import * as path from "path";
import { FolderWatch, FolderWatchDelta } from "../model/folderWatch";
import { normalizeForCompare } from "../utils/pathCompare";

/**
 * The file a delta or unseen entry stands for: a file watch IS its target, while a
 * folder watch's entries are relative to the watched folder.
 */
export function deltaUri(watch: FolderWatch, file: string): vscode.Uri {
  return watch.isFile
    ? vscode.Uri.file(watch.target)
    : vscode.Uri.file(path.join(watch.target, file));
}

// Every property of a tab input that names a file the editor puts on screen: text,
// custom-editor and notebook tabs (`uri`), both sides of a diff, and the result and
// two inputs of a three-way merge editor.
const SHOWN_URI_KEYS = ["uri", "original", "modified", "result", "input1", "input2"] as const;
// Open also takes the merge `base`: the tab holds that file, but may not display it.
const OPEN_URI_KEYS = [...SHOWN_URI_KEYS, "base"] as const;

// The files behind a tab input. Matched on shape rather than by tab-input class,
// which also covers the merge editor, whose input class the typed API lacks.
// Webviews and terminals carry none of these.
function tabUris(input: unknown, keys: ReadonlyArray<(typeof OPEN_URI_KEYS)[number]>): Array<vscode.Uri | undefined> {
  const shape = input as Partial<Record<(typeof OPEN_URI_KEYS)[number], vscode.Uri>> | undefined;
  return keys.map((key) => shape?.[key]);
}

// The comparison key of a path: separators normalized, and case folded where the
// filesystem ignores it, because a tab and a watch can spell one path differently.
function pathKey(fsPath: string): string {
  return normalizeForCompare(path.normalize(fsPath));
}

/** The comparison keys of the local files a window has open, and of those on screen. */
export interface WindowFiles {
  /** A tab in any group, or a visible editor. */
  readonly open: ReadonlySet<string>;
  /** In a focused window: the active tab of a group, or a visible editor, without unsaved edits. */
  readonly visible: ReadonlySet<string>;
}

// The keys of the local files among some tab inputs and document uris.
function fileKeys(uris: Array<vscode.Uri | undefined>): Set<string> {
  return new Set(
    uris
      .filter((uri): uri is vscode.Uri => uri !== undefined && uri.scheme === "file")
      .map((uri) => pathKey(uri.fsPath))
  );
}

// The files whose content on disk is on screen. An unfocused window shows the user
// nothing, and a tab or document with unsaved edits shows those edits rather than
// what was just written to the file.
function shownUris(): Array<vscode.Uri | undefined> {
  if (!vscode.window.state.focused) {
    return [];
  }
  // Each group shows its active tab, whichever group has the focus.
  const tabs = vscode.window.tabGroups.all.flatMap((group) =>
    group.activeTab && !group.activeTab.isDirty ? tabUris(group.activeTab.input, SHOWN_URI_KEYS) : []
  );
  const editors = vscode.window.visibleTextEditors.filter((e) => !e.document.isDirty).map((e) => e.document.uri);
  return [...tabs, ...editors];
}

/**
 * What the window has open right now. Tabs cover background tabs that have no editor;
 * visible editors cover an editor the tab model does not list. Loaded documents are
 * deliberately not consulted: extensions load documents the user never sees.
 */
export function windowFiles(): WindowFiles {
  const tabs = vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.flatMap((tab) => tabUris(tab.input, OPEN_URI_KEYS))
  );
  const editors = vscode.window.visibleTextEditors.map((e) => e.document.uri);
  return { open: fileKeys([...tabs, ...editors]), visible: fileKeys(shownUris()) };
}

/**
 * The files of a delta that count as seen. A new file only has to be open: the user
 * already has it. A changed file has to be visible, because a background tab says
 * nothing about whether the new content was looked at. A caller covering several
 * watches passes one `files`, so the window's tabs are walked once per pass.
 */
export function seenInWindow(watch: FolderWatch, delta: FolderWatchDelta, files = windowFiles()): FolderWatchDelta {
  const within = (keys: ReadonlySet<string>) => (entry: string): boolean =>
    keys.has(pathKey(deltaUri(watch, entry).fsPath));
  return { added: delta.added.filter(within(files.open)), changed: delta.changed.filter(within(files.visible)) };
}

/**
 * The delta without the files that count as seen: announcing those tells the user
 * nothing. `pendingChanges` are entries already unseen as changes; one that now reads
 * as added (deleted and written again) still has to be visible. Call it immediately
 * before showing the toast, so a file opened between its detection and the toast is
 * covered too. Only the announcement is filtered; the baseline and the unseen count
 * are the caller's.
 */
export function withoutSeenFiles(
  watch: FolderWatch,
  delta: FolderWatchDelta,
  pendingChanges: ReadonlySet<string>
): FolderWatchDelta {
  const seen = seenInWindow(watch, {
    added: delta.added.filter((file) => !pendingChanges.has(file)),
    changed: [...delta.changed, ...delta.added.filter((file) => pendingChanges.has(file))],
  });
  const had = new Set([...seen.added, ...seen.changed]);
  return {
    added: delta.added.filter((file) => !had.has(file)),
    changed: delta.changed.filter((file) => !had.has(file)),
  };
}
