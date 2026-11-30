import * as vscode from "vscode";
import * as path from "path";
import { ShortcutStore } from "../model/shortcutStore";
import { Shortcut, shortcutKind, isAnnotationShortcut } from "../model/shortcut";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { globalStoredPath } from "../model/shortcutPaths";
import { isCaseInsensitiveFS, relativeUriPath } from "../utils/pathCompare";
import { l10n } from "../i18n/l10n";

// After one shortcut is re-pointed, finds other stored shortcuts whose missing files sat
// in the same old folder and now have a same-named file in the new one, and offers to
// re-point them together, with Undo. Nothing is changed without a confirmation.

// The editor cuts a notification off past this many characters. A longer list moves to a
// dialog, because nothing may be updated that the confirmation did not show.
const TOAST_LIMIT = 1000;

/** Where the first shortcut's file was, and where it is now. */
export interface FileMove {
  readonly from: vscode.Uri;
  readonly to: vscode.Uri;
}

// One shortcut that can follow the move, with both ends of its own change.
interface Sibling {
  readonly id: string;
  readonly name: string;
  readonly oldStored: string;
  readonly from: vscode.Uri;
  readonly to: vscode.Uri;
  // The new path exactly as the store will save it, which is also what is shown.
  readonly shown: string;
}

// The folder holding a file, as comparable text. The scheme and authority are part of it,
// so equal paths on two different machines or providers never count as one folder.
function folderKey(uri: vscode.Uri): string {
  const key = `${uri.scheme}://${uri.authority}${path.posix.dirname(uri.path)}`;
  return isCaseInsensitiveFS() ? key.toLowerCase() : key;
}

// What is on disk at a URI. Only the file system's own "not found" means missing: a
// permission or connection error says nothing about the file, so nothing is re-pointed
// on the strength of it.
type DiskState =
  | { readonly kind: "present"; readonly stat: vscode.FileStat }
  | { readonly kind: "missing" }
  | { readonly kind: "unknown"; readonly error: string };

async function diskState(uri: vscode.Uri): Promise<DiskState> {
  try {
    return { kind: "present", stat: await vscode.workspace.fs.stat(uri) };
  } catch (err) {
    if ((err as { code?: unknown }).code === "FileNotFound") {
      return { kind: "missing" };
    }
    return { kind: "unknown", error: errorText(err) };
  }
}

// The readable part of whatever was thrown.
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// A file (not a folder) is there to be pointed at.
function isFile(state: DiskState): boolean {
  return state.kind === "present" && (state.stat.type & vscode.FileType.Directory) === 0;
}

// Stored, file-backed shortcuts other than the one just re-pointed. Auto and recipe
// shortcuts have no stored path to rewrite. Ids are generated at random and nothing
// enforces uniqueness, so a hand-copied project file can repeat one; such a shortcut is
// left out, since the store saves by id and could write the wrong one.
function candidates(store: ShortcutStore, pivotId: string): Shortcut[] {
  const all = [...store.getProjectShortcuts(), ...store.getGlobalShortcuts()];
  return all.filter(
    (s) =>
      s.id !== pivotId &&
      !s.isAuto &&
      !s.isRecipe &&
      !isAnnotationShortcut(s) &&
      shortcutKind(s) === "file" &&
      all.filter((other) => other.id === s.id).length === 1
  );
}

// The change this shortcut would get, or undefined when it did not move the same way.
async function siblingFor(
  store: ShortcutStore,
  shortcut: Shortcut,
  move: FileMove
): Promise<Sibling | undefined> {
  await store.settled();
  const from = store.resolveUri(shortcut);
  if (!from || folderKey(from) !== folderKey(move.from)) {
    return undefined;
  }
  const to = vscode.Uri.joinPath(move.to, "..", path.posix.basename(from.path));
  if ((await diskState(from)).kind !== "missing" || !isFile(await diskState(to))) {
    return undefined;
  }
  // The same rule the store enforces: a project shortcut stays in its own folder, and a
  // nested workspace folder counts as a different one.
  const own = shortcut.scope === "project" ? store.folderOf(shortcut) : undefined;
  if (
    shortcut.scope === "project" &&
    (!own || vscode.workspace.getWorkspaceFolder(to)?.uri.toString() !== own.uri.toString())
  ) {
    return undefined;
  }
  return {
    id: shortcut.id,
    name: shortcutDisplayName(shortcut),
    oldStored: shortcut.path,
    from,
    to,
    shown: own ? relativeUriPath(own.uri.path, to.path) : globalStoredPath(to),
  };
}

// Every other shortcut that can follow the move. A rename inside one folder moves nothing
// else, so it offers nothing.
async function findSiblings(
  store: ShortcutStore,
  pivotId: string,
  move: FileMove
): Promise<Sibling[]> {
  if (folderKey(move.from) === folderKey(move.to)) {
    return [];
  }
  const found: Sibling[] = [];
  for (const shortcut of candidates(store, pivotId)) {
    const sibling = await siblingFor(store, shortcut, move);
    if (sibling) {
      found.push(sibling);
    }
  }
  return found;
}

// The single confirmation. It is not modal while the list fits a notification, so the
// Try Again toast already on screen stays usable.
async function confirmSiblings(pivot: Shortcut, siblings: readonly Sibling[]): Promise<boolean> {
  const lines = siblings.map((s) => l10n("pin.siblings.item", { name: s.name, path: s.shown }));
  const values = { name: shortcutDisplayName(pivot), count: siblings.length };
  const update = l10n("pin.siblings.update");
  const message = l10n("pin.siblings.offer", { ...values, list: lines.join("; ") });
  const choice =
    message.length <= TOAST_LIMIT
      ? await vscode.window.showInformationMessage(message, update)
      : await vscode.window.showInformationMessage(
          l10n("pin.siblings.offerLong", values),
          { modal: true, detail: lines.join("\n") },
          update
        );
  return choice === update;
}

// One write: what the shortcut must still hold, what it holds afterwards, and how.
interface PathWrite {
  readonly item: Sibling;
  readonly expected: string;
  readonly wanted: string;
  readonly apply: (current: Shortcut) => Promise<boolean>;
}

// Write one path through the store, but only while the shortcut still holds `expected`:
// it may have been edited or removed while a notification waited. Returns the reason
// text for a failure, or undefined on success.
async function writePath(store: ShortcutStore, write: PathWrite): Promise<string | undefined> {
  const { item } = write;
  await store.settled();
  const current = store.findShortcut(item.id);
  if (!current || current.path !== write.expected) {
    return item.name;
  }
  const folder = store.folderOf(current);
  try {
    return (await write.apply(current)) ? undefined : item.name;
  } catch (err) {
    // The throw can come from the refresh that follows the write. What is persisted
    // decides: a path that landed counts as saved, so Undo covers it.
    const stored = await store.readStoredPath(current, folder).catch(() => undefined);
    // Rebuild the cache for the writes still to come; this one is already reported.
    await store.refresh().catch(() => undefined);
    return stored === write.wanted
      ? undefined
      : l10n("pin.siblings.error", { name: item.name, error: errorText(err) });
  }
}

// Both ends are checked again, since either can change while the offer waits. Returns
// why this shortcut must be left alone, or undefined to go ahead.
async function skipReason(item: Sibling): Promise<string | undefined> {
  const from = await diskState(item.from);
  if (from.kind === "present") {
    return l10n("pin.siblings.back", { name: item.name });
  }
  const to = await diskState(item.to);
  for (const state of [from, to]) {
    if (state.kind === "unknown") {
      return l10n("pin.siblings.error", { name: item.name, error: state.error });
    }
  }
  return isFile(to) ? undefined : item.name;
}

// Save each confirmed change, then report exactly what was and was not written.
async function applySiblings(store: ShortcutStore, siblings: readonly Sibling[]): Promise<void> {
  const saved: Sibling[] = [];
  const failed: string[] = [];
  for (const item of siblings) {
    const reason =
      (await skipReason(item)) ??
      (await writePath(store, {
        item,
        expected: item.oldStored,
        wanted: item.shown,
        apply: (current) => store.updateShortcutPath(current, item.to),
      }));
    if (reason === undefined) {
      saved.push(item);
    } else {
      failed.push(reason);
    }
  }
  await reportSaved(store, saved, failed);
}

// The result toast. Undo is offered whenever anything was written, partial or not.
async function reportSaved(
  store: ShortcutStore,
  saved: readonly Sibling[],
  failed: readonly string[]
): Promise<void> {
  const values = { saved: saved.map((s) => s.name).join(", "), failed: failed.join(", ") };
  if (saved.length === 0) {
    vscode.window.showWarningMessage(l10n("pin.siblings.failed", values));
    return;
  }
  const undo = l10n("pin.siblings.undo");
  const choice =
    failed.length === 0
      ? await vscode.window.showInformationMessage(l10n("pin.siblings.saved", values), undo)
      : await vscode.window.showWarningMessage(l10n("pin.siblings.partial", values), undo);
  if (choice === undo) {
    await undoSiblings(store, saved);
  }
}

// Put the old stored strings back, only where the shortcut still holds what was written.
// Whatever could not be restored is named, and Undo stays on offer for those.
async function undoSiblings(store: ShortcutStore, saved: readonly Sibling[]): Promise<void> {
  const restored: string[] = [];
  const failed: string[] = [];
  const remaining: Sibling[] = [];
  for (const item of saved) {
    const reason = await writePath(store, {
      item,
      expected: item.shown,
      wanted: item.oldStored,
      apply: (current) => store.restoreShortcutPath(current, item.oldStored),
    });
    if (reason === undefined) {
      restored.push(item.name);
    } else {
      failed.push(reason);
      remaining.push(item);
    }
  }
  const values = { restored: restored.join(", "), failed: failed.join(", ") };
  if (remaining.length === 0) {
    vscode.window.showInformationMessage(l10n("pin.siblings.restored", values));
    return;
  }
  const undo = l10n("pin.siblings.undo");
  const key = restored.length > 0 ? "pin.siblings.restorePartial" : "pin.siblings.restoreFailed";
  if ((await vscode.window.showWarningMessage(l10n(key, values), undo)) === undo) {
    await undoSiblings(store, remaining);
  }
}

/** Offers to re-point the other shortcuts whose files moved along with this one's. */
export async function offerSiblingRepoint(
  store: ShortcutStore,
  pivot: Shortcut,
  move: FileMove
): Promise<void> {
  // This runs beside the Try Again offer, so a failure here is reported, never thrown.
  try {
    const siblings = await findSiblings(store, pivot.id, move);
    if (siblings.length === 0) {
      return;
    }
    if (await confirmSiblings(pivot, siblings)) {
      await applySiblings(store, siblings);
    } else {
      const names = siblings.map((s) => s.name).join(", ");
      vscode.window.showInformationMessage(l10n("pin.siblings.declined", { names }));
    }
  } catch (err) {
    vscode.window.showErrorMessage(
      l10n("pin.siblings.scanFailed", { name: shortcutDisplayName(pivot), error: errorText(err) })
    );
  }
}
