import * as vscode from "vscode";
import { ShortcutStore } from "../model/shortcutStore";
import { Shortcut } from "../model/shortcut";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { projectFileUriOn } from "../model/shortcutProjectFile";
import {
  IdChange,
  IdContainer,
  IdList,
  Occurrence,
  assignNewIds,
  remapIds,
  sharedIds,
} from "../model/sharedIds";
import { getOutputChannel } from "../exec/terminalRunner";
import { scheduleErrors } from "../exec/scheduleErrors";
import { errorText, isMissingError } from "../utils/diskState";
import { TOAST_LIMIT } from "./siblingRepoint";
import { l10n } from "../i18n/l10n";

// Tells the user when shortcuts share an id and repairs them on request, with Undo.
// Nothing is written until Repair is chosen: a project file may be shared by a team.

// A container together with the way to write its (edited) data back.
interface StoredContainer extends IdContainer {
  // Stable across reads (the folder URI), unlike the container object itself.
  readonly key: string;
  readonly save: () => Promise<void>;
}

// A folder whose shortcuts file is there but could not be read or parsed.
interface Unreadable {
  readonly key: string;
  readonly where: string;
  readonly error: string;
}

// What one read of everything produced.
interface Reading {
  readonly containers: StoredContainer[];
  readonly unreadable: Unreadable[];
}

// The error last logged per folder. Every store change re-reads, so the same failure is
// logged once until the file reads again.
const loggedUnreadable = new Map<string, string>();

// The file's own indentation and line ending, so a repair shows up in a diff as the
// changed ids rather than a reformatted file.
function serialize(doc: unknown, original: string): string {
  const indent = /^([ \t]+)"/m.exec(original)?.[1] ?? 2;
  const text = `${JSON.stringify(doc, null, indent)}\n`;
  return original.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text;
}

// The active list of a parsed file plus one list per inactive set.
function listsOf(doc: { pins?: unknown; sets?: unknown }): IdList[] {
  const lists: IdList[] = [{ pins: Array.isArray(doc.pins) ? doc.pins : [] }];
  for (const set of Array.isArray(doc.sets) ? doc.sets : []) {
    if (set && typeof set.name === "string" && Array.isArray(set.pins)) {
      lists.push({ pins: set.pins, set: set.name });
    }
  }
  return lists;
}

// One folder's file as parsed. A file that is absent or does not parse holds nothing to
// repair, and must not be rewritten: absent yields undefined, unreadable says why.
async function folderContainer(
  folder: vscode.WorkspaceFolder
): Promise<StoredContainer | Unreadable | undefined> {
  const uri = projectFileUriOn(folder);
  try {
    const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
    const doc = JSON.parse(text) as { pins?: unknown; sets?: unknown } | null;
    // It reads again, so a later failure is news.
    loggedUnreadable.delete(folder.uri.toString());
    if (!doc || typeof doc !== "object") {
      return undefined;
    }
    return {
      key: folder.uri.toString(),
      where: folder.name,
      global: false,
      lists: listsOf(doc),
      save: async () => {
        await vscode.workspace.fs.writeFile(uri, Buffer.from(serialize(doc, text), "utf8"));
      },
    };
  } catch (err) {
    // No file at all is normal (a read-only folder never gets one) and is not logged.
    const key = folder.uri.toString();
    if (isMissingError(err)) {
      loggedUnreadable.delete(key);
      return undefined;
    }
    const error = errorText(err);
    if (loggedUnreadable.get(key) !== error) {
      loggedUnreadable.set(key, error);
      getOutputChannel().appendLine(
        l10n("pin.sharedId.unreadable", { folder: folder.name, error })
      );
    }
    return { key, where: folder.name, error };
  }
}

// Everything that stores shortcuts, project folders first (the order lookups use).
async function readContainers(store: ShortcutStore): Promise<Reading> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const project = await Promise.all(folders.map(folderContainer));
  const global = store.readRawGlobalShortcuts();
  const containers: StoredContainer[] = [];
  const unreadable: Unreadable[] = [];
  for (const read of project) {
    if (read && "error" in read) {
      unreadable.push(read);
    } else if (read) {
      containers.push(read);
    }
  }
  containers.push({
    key: "global",
    where: l10n("pin.sharedId.global"),
    global: true,
    lists: [{ pins: global }],
    save: () => store.writeRawGlobalShortcuts(global),
  });
  return { containers, unreadable };
}

// The shortcut's own name, tolerating a hand-edited entry with no path.
function nameOf(occurrence: Occurrence): string {
  const pin = occurrence.pin;
  const path = typeof pin.path === "string" ? pin.path : "";
  const label = typeof pin.label === "string" ? pin.label : undefined;
  return shortcutDisplayName({ ...pin, path, label } as Shortcut) || pin.id;
}

// The name plus where it is stored, since copies of one shortcut share a name.
function describe(occurrence: Occurrence): string {
  const name = nameOf(occurrence);
  const set = occurrence.list.set;
  if (occurrence.container.global) {
    return l10n("pin.sharedId.itemGlobal", { name });
  }
  const folder = occurrence.container.where;
  return set === undefined
    ? l10n("pin.sharedId.item", { name, folder })
    : l10n("pin.sharedId.itemSet", { name, folder, set });
}

// Rebuilds the tree after a write. The write has already landed, so a refresh failure is
// reported on its own rather than as a failed repair.
async function refreshAfterWrite(store: ShortcutStore): Promise<void> {
  try {
    await store.refresh();
  } catch (err) {
    getOutputChannel().appendLine(l10n("pin.sharedId.refreshFailed", { error: errorText(err) }));
  }
}

// What a set of writes achieved.
interface Written {
  readonly saved: Set<IdContainer>;
  readonly failed: string[];
}

// Saves each container on its own, so one read-only file does not stop the rest.
async function saveEach(containers: readonly StoredContainer[]): Promise<Written> {
  const saved = new Set<IdContainer>();
  const failed: string[] = [];
  for (const container of containers) {
    try {
      await container.save();
      saved.add(container);
    } catch (err) {
      failed.push(l10n("pin.sharedId.failedItem", { where: container.where, error: errorText(err) }));
    }
  }
  return { saved, failed };
}

/** Gives all but one holder of each shared id a new id, and reports it with Undo. */
export async function repairSharedIds(store: ShortcutStore): Promise<void> {
  try {
    // Read and saved in the store's write queue, so no other write lands between.
    const { changes, written } = await store.inTurn(async () => {
      // Read afresh: the files may have changed while the notification waited.
      const { containers } = await readContainers(store);
      const changes = assignNewIds(sharedIds(containers), () => store.freshId());
      const touched = containers.filter((c) => changes.some((x) => x.occurrence.container === c));
      return { changes, written: await saveEach(touched) };
    });
    if (changes.length === 0) {
      vscode.window.showInformationMessage(l10n("pin.sharedId.none"));
      return;
    }
    // Before the refresh, which lays held run times over the new ids.
    await carryRecords(store, changes.filter((c) => written.saved.has(c.occurrence.container)), false);
    await refreshAfterWrite(store);
    await reportRepair(store, changes, written);
  } catch (err) {
    vscode.window.showErrorMessage(l10n("pin.sharedId.error", { error: errorText(err) }));
  }
}

// The result of a repair. Undo is offered whenever anything was written.
async function reportRepair(
  store: ShortcutStore,
  changes: readonly IdChange[],
  written: Written
): Promise<void> {
  const done = changes.filter((c) => written.saved.has(c.occurrence.container));
  const values = {
    saved: done.map((c) => describe(c.occurrence)).join(", "),
    failed: written.failed.join(", "),
  };
  if (done.length === 0) {
    vscode.window.showWarningMessage(l10n("pin.sharedId.failed", values));
    return;
  }
  const undo = l10n("pin.sharedId.undo");
  const choice =
    written.failed.length === 0
      ? await vscode.window.showInformationMessage(l10n("pin.sharedId.repaired", values), undo)
      : await vscode.window.showWarningMessage(l10n("pin.sharedId.partial", values), undo);
  if (choice === undo) {
    await undoRepair(store, done);
  }
}

// Moves the per-copy records (held run times, last scheduled-run error) to the ids just
// written; `back` for Undo.
async function carryRecords(
  store: ShortcutStore,
  changes: readonly IdChange[],
  back: boolean
): Promise<void> {
  const renames = changes.map((c) => {
    const container = c.occurrence.container as StoredContainer;
    const from = back ? c.newId : c.oldId;
    return {
      folderUri: container.global ? undefined : container.key,
      from,
      to: back ? c.oldId : c.newId,
      // The copy that kept the id still needs its own records.
      keepFrom: stillRenamed([container], new Map([[from, from]])).size > 0,
    };
  });
  scheduleErrors.move(await store.followRenames(renames));
}

// Puts the old ids back wherever the new ones now appear, which leaves every other edit
// made since the repair in place.
async function undoRepair(store: ShortcutStore, done: readonly IdChange[]): Promise<void> {
  try {
    const back = new Map(done.map((c) => [c.newId, c.oldId]));
    const { unreadable, present, written } = await store.inTurn(async () => {
      const { containers, unreadable } = await readContainers(store);
      // Taken before the edit: a shortcut removed since the repair must not be reported
      // as restored.
      const present = stillRenamed(containers, back);
      const written = await saveEach(containers.filter((c) => remapIds(c, back)));
      return { unreadable, present, written };
    });
    // Records move only where the old ids were written, judged against the data as saved.
    const saved = new Map([...written.saved].map((c) => [(c as StoredContainer).key, c]));
    const undone = done.flatMap((c) => {
      const container = saved.get((c.occurrence.container as StoredContainer).key);
      return container ? [{ ...c, occurrence: { ...c.occurrence, container } }] : [];
    });
    await carryRecords(store, undone, true);
    await refreshAfterWrite(store);
    const after = await readContainers(store);
    const left = stillRenamed(after.containers, back);
    // A file that cannot be read still holds its new ids as far as anyone can tell, so
    // its shortcuts are neither restored nor gone.
    const involved = new Set(done.map((c) => (c.occurrence.container as StoredContainer).key));
    const blocked = new Map(
      [...unreadable, ...after.unreadable]
        .filter((u) => involved.has(u.key))
        .map((u) => [u.key, l10n("pin.sharedId.failedItem", { where: u.where, error: u.error })])
    );
    const failed = [...written.failed, ...blocked.values()];
    const names = (ids: (id: string) => boolean): string =>
      done.filter((c) => ids(c.newId)).map((c) => describe(c.occurrence)).join(", ");
    const restored = names((id) => present.has(id) && !left.has(id));
    if (failed.length === 0 && left.size === 0) {
      vscode.window.showInformationMessage(
        restored
          ? l10n("pin.sharedId.restored", { restored })
          : l10n("pin.sharedId.nothingToRestore")
      );
      return;
    }
    const values = { restored, failed: failed.join(", ") || names((id) => left.has(id)) };
    const key = restored ? "pin.siblings.restorePartial" : "pin.siblings.restoreFailed";
    const undo = l10n("pin.sharedId.undo");
    if ((await vscode.window.showWarningMessage(l10n(key, values), undo)) === undo) {
      await undoRepair(store, done);
    }
  } catch (err) {
    vscode.window.showErrorMessage(l10n("pin.sharedId.error", { error: errorText(err) }));
  }
}

// The new ids that are stored somewhere.
function stillRenamed(
  containers: readonly IdContainer[],
  back: ReadonlyMap<string, string>
): Set<string> {
  const found = new Set<string>();
  for (const list of containers.flatMap((c) => c.lists)) {
    for (const pin of list.pins) {
      const id = (pin as { id?: unknown } | null)?.id;
      if (typeof id === "string" && back.has(id)) {
        found.add(id);
      }
    }
  }
  return found;
}

// Names every shortcut involved and offers Repair. Dismissing it changes nothing. A list
// too long for a notification is shown in a dialog first, opened only by choice, so
// nothing is ever repaired that was not listed.
async function offerRepair(
  store: ShortcutStore,
  shared: ReadonlyMap<string, readonly Occurrence[]>
): Promise<void> {
  const groups = [...shared.values()].map((seen) => seen.map(describe).join(", "));
  const repair = l10n("pin.sharedId.repair");
  const message = l10n("pin.sharedId.offer", { list: groups.join("; ") });
  if (message.length <= TOAST_LIMIT) {
    if ((await vscode.window.showWarningMessage(message, repair)) === repair) {
      await repairSharedIds(store);
    }
    return;
  }
  const review = l10n("pin.sharedId.review");
  if ((await vscode.window.showWarningMessage(l10n("pin.sharedId.offerLong"), review)) !== review) {
    return;
  }
  const confirmed = await vscode.window.showWarningMessage(
    l10n("pin.sharedId.offerLong"),
    { modal: true, detail: groups.join("\n") },
    repair
  );
  if (confirmed === repair) {
    await repairSharedIds(store);
  }
}

/**
 * The one guard for anything that writes or removes by id: when the id is shared it says
 * so, offers Repair, and returns true so the caller stops. Auto and recipe shortcuts have
 * no stored entry that another copy could be mistaken for, so they always pass.
 */
export function refuseSharedId(store: ShortcutStore, shortcut: Shortcut): boolean {
  if (shortcut.isAuto || shortcut.isRecipe || !store.isSharedId(shortcut.id)) {
    return false;
  }
  const repair = l10n("pin.sharedId.repair");
  const message = l10n("pin.sharedId.refused", { name: shortcutDisplayName(shortcut) });
  // Not awaited: the refused action is over either way.
  void vscode.window.showWarningMessage(message, repair).then((choice) => {
    if (choice === repair) {
      return repairSharedIds(store);
    }
    return undefined;
  });
  return true;
}

/** A command handler that runs only when the shortcut's id is its own. */
export function unlessShared(
  store: ShortcutStore,
  run: (shortcut: Shortcut) => unknown
): (shortcut: Shortcut) => unknown {
  return (shortcut) => (refuseSharedId(store, shortcut) ? undefined : run(shortcut));
}

/**
 * Checks for shared ids now and after every store change, without blocking the caller.
 * Each shared id is announced once per session.
 */
export function watchSharedIds(store: ShortcutStore): vscode.Disposable {
  const announced = new Set<string>();
  let scanning = false;
  let again = false;
  const scan = async (): Promise<void> => {
    // A change during a scan asks for one more pass instead of a second reader.
    if (scanning) {
      again = true;
      return;
    }
    scanning = true;
    try {
      do {
        again = false;
        const shared = sharedIds((await readContainers(store)).containers);
        const fresh = [...shared.keys()].filter((id) => !announced.has(id));
        if (fresh.length > 0) {
          fresh.forEach((id) => announced.add(id));
          // Not awaited: it waits for a click, and later changes must still be scanned.
          void offerRepair(store, shared);
        }
      } while (again);
    } catch (err) {
      getOutputChannel().appendLine(l10n("pin.sharedId.error", { error: errorText(err) }));
    } finally {
      scanning = false;
    }
  };
  const listener = store.onDidChange(() => void scan());
  void scan();
  return listener;
}
