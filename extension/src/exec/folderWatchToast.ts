// Toast text and actions for the folder/file/repo watches: list formatting, the
// new-vs-changed wording and the open action. Split out of folderWatchEngine.
import * as vscode from "vscode";
import * as path from "path";
import { FolderWatch, FolderWatchDelta } from "../model/folderWatch";
import { l10n } from "../i18n/l10n";
import { GitHubWatchItem, newestRepoItem } from "../github/githubTypes";
import { pathEquals } from "../utils/pathCompare";

// How many filenames a toast lists before collapsing the rest into "+N more", so a
// burst of new files names the first few (UX: name the item) without an unbounded
// wall of text.
const MAX_LISTED = 5;

// List up to MAX_LISTED item titles as "#N title", then "+N more", mirroring
// formatFiles for the repo-watch toast.
function formatItems(items: GitHubWatchItem[]): string {
  const shown = items.slice(0, MAX_LISTED).map((i) => `#${i.number} ${i.title}`);
  const extra = items.length - shown.length;
  return extra > 0
    ? l10n("folderWatch.fileListMore", { files: shown.join(", "), more: extra })
    : shown.join(", ");
}

// List up to MAX_LISTED filenames, then "+N more", so the toast names files
// without an unbounded list. Basename only — the folder is already named.
function formatFiles(files: string[]): string {
  const shown = files
    .slice(0, MAX_LISTED)
    .map((f) => f.split("/").pop() ?? f);
  const extra = files.length - shown.length;
  return extra > 0
    ? l10n("folderWatch.fileListMore", { files: shown.join(", "), more: extra })
    : shown.join(", ");
}

// What the user chose on a folder-watch toast that the CALLER must act on: the
// engine owns the store, so the toast only reports the choice. Open and a closed
// toast need no caller action and resolve undefined.
export type FolderToastOutcome = "dismiss" | "mute";

// Builds the toast sentence for a folder-watch delta. Split out of
// toastFolderDelta so the wording rules live apart from the button handling.
function folderDeltaMessage(
  delta: FolderWatchDelta,
  isStartup: boolean,
  label: string,
  summary: string
): string {
  const hasAdded = delta.added.length > 0;
  const hasChanged = delta.changed.length > 0;
  // Name new vs changed precisely rather than collapsing both into one
  // ambiguous "new or changed" verb: a mixed batch states each count so the
  // reader knows which files arrived vs which were edited. The startup variants
  // add the "while you were away" framing for closed-window arrivals.
  if (hasAdded && hasChanged) {
    return l10n(
      isStartup ? "folderWatch.mixedFilesStartup" : "folderWatch.mixedFiles",
      {
        added: delta.added.length,
        changed: delta.changed.length,
        label,
        files: summary,
      }
    );
  }
  // A batch that is purely edits must read as "changed" (not "new").
  if (hasChanged) {
    return l10n(
      isStartup
        ? "folderWatch.changedFilesStartup"
        : "folderWatch.changedFiles",
      { count: delta.changed.length, label, files: summary }
    );
  }
  // Remaining case: purely new files.
  return l10n(
    isStartup ? "folderWatch.newFilesStartup" : "folderWatch.newFiles",
    { count: delta.added.length, label, files: summary }
  );
}

// The file a delta entry stands for: a file watch IS its target, while a folder
// watch's entries are relative to the watched folder.
function deltaUri(watch: FolderWatch, file: string): vscode.Uri {
  return watch.isFile
    ? vscode.Uri.file(watch.target)
    : vscode.Uri.file(path.join(watch.target, file));
}

// The file behind a tab input. Matched on shape rather than by tab-input class so
// text, custom-editor and notebook tabs (`uri`) and the edited side of a diff
// (`modified`) all count as having the file open. Webviews and terminals carry
// neither.
function tabUri(input: unknown): vscode.Uri | undefined {
  const shape = input as { uri?: vscode.Uri; modified?: vscode.Uri } | undefined;
  return shape?.uri ?? shape?.modified;
}

// Every local file the window has open right now. Tabs cover background tabs that
// have no editor; visible editors cover an editor the tab model does not list.
// Loaded documents are deliberately not consulted: extensions load documents the
// user never sees.
function openFilePaths(): string[] {
  const tabs = vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.map((tab) => tabUri(tab.input))
  );
  const editors = vscode.window.visibleTextEditors.map((e) => e.document.uri);
  return [...tabs, ...editors]
    .filter((uri): uri is vscode.Uri => uri !== undefined && uri.scheme === "file")
    .map((uri) => path.normalize(uri.fsPath));
}

/**
 * The delta without the files already open in this window: announcing a file the
 * user has open tells them nothing. Call it immediately before showing the toast,
 * so a file opened between its detection and the toast is covered too. Only the
 * announcement is filtered; the baseline and the unseen count are the caller's.
 */
export function withoutOpenFiles(watch: FolderWatch, delta: FolderWatchDelta): FolderWatchDelta {
  const open = openFilePaths();
  const closed = (file: string): boolean => {
    const target = path.normalize(deltaUri(watch, file).fsPath);
    // pathEquals, because a tab and the watch can spell one path in different casing.
    return !open.some((candidate) => pathEquals(candidate, target));
  };
  return { added: delta.added.filter(closed), changed: delta.changed.filter(closed) };
}

// Opens the first changed/new file (folder watch) or the target itself (file
// watch), so the Open action lands the user on the thing the toast named.
async function openFirst(watch: FolderWatch, files: string[]): Promise<void> {
  const toOpen = deltaUri(watch, files[0]);
  try {
    await vscode.window.showTextDocument(toOpen, { preview: true });
  } catch {
    // A binary or unopenable file: reveal it in the Explorer instead of failing.
    await vscode.commands.executeCommand("revealInExplorer", toOpen);
  }
}

/**
 * Shows one toast for the new and changed files of a folder watch, worded for a startup scan or a live change.
 * Resolves "dismiss" or "mute" when the caller must update the store, otherwise undefined.
 */
export async function toastFolderDelta(
  watch: FolderWatch,
  delta: FolderWatchDelta,
  isStartup: boolean,
  label: string
): Promise<FolderToastOutcome | undefined> {
  // Ordered new-then-changed so the listed filenames line up with the split
  // counts the message states.
  const files = [...delta.added, ...delta.changed];
  const message = folderDeltaMessage(delta, isStartup, label, formatFiles(files));

  const open = l10n("folderWatch.open");
  // Dismiss is the middle ground between ignoring the toast (the badge keeps
  // counting) and muting/disabling the whole watch: the user has seen these files
  // and wants them off the badge, but the watch must keep alerting for the next one.
  const dismiss = l10n("folderWatch.dismiss");
  // Mute is the time-boxed version: a burst-heavy watch can be quieted for an hour
  // without losing detection or the badge.
  const mute = l10n("folderWatch.muteHour");
  const choice = await vscode.window.showInformationMessage(message, open, dismiss, mute);
  // Dismiss and mute need the caller's store, so they are reported, not handled.
  if (choice === dismiss) {
    return "dismiss";
  }
  if (choice === mute) {
    return "mute";
  }
  // Only an explicit Open acts here; a closed toast (undefined) does nothing.
  if (choice === open) {
    await openFirst(watch, files);
  }
  return undefined;
}

// Toast for a repo watch: names the new issues/PRs by title (not just a count,
// matching the folder-watch toast's "name the item" convention) and opens the
// newest one on GitHub. delta.added holds the composite keys ("issue:123");
// delta.changed is always empty for a repo watch (mode is fixed to "new").
export async function toastRepoItems(
  delta: FolderWatchDelta,
  items: GitHubWatchItem[],
  label: string
): Promise<void> {
  const byKey = new Map(items.map((i) => [i.key, i]));
  const newItems = delta.added
    .map((key) => byKey.get(key))
    .filter((i): i is GitHubWatchItem => i !== undefined);
  if (newItems.length === 0) {
    return;
  }
  const issueCount = newItems.filter((i) => i.kind === "issue").length;
  const prCount = newItems.filter((i) => i.kind === "pr").length;
  const summary = formatItems(newItems);

  let message: string;
  if (issueCount > 0 && prCount > 0) {
    message = l10n("github.newMixed", {
      issues: issueCount,
      prs: prCount,
      label,
      items: summary,
    });
  } else if (prCount > 0) {
    message = l10n("github.newPrs", { count: prCount, label, items: summary });
  } else {
    message = l10n("github.newIssues", { count: issueCount, label, items: summary });
  }

  const open = l10n("folderWatch.open");
  const choice = await vscode.window.showInformationMessage(message, open);
  if (choice !== open) {
    return;
  }
  const target = newestRepoItem(newItems);
  if (target) {
    await vscode.env.openExternal(vscode.Uri.parse(target.htmlUrl));
  }
}
