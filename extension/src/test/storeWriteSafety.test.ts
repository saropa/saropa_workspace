// Store write safety, driven through a real ShortcutStore over two temp folders: refused
// writes say so, concurrent writes all land, a captured shortcut never matches another one,
// same-named folders keep their own recipe rows, and a shared-id repair (and its Undo)
// carries the held run times and schedule errors with the id.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import {
  Uri,
  __setWorkspaceFolders,
  __setConfig,
  __resetConfig,
  __resetWarnings,
  __resetInfo,
  __setInfoAnswer,
} from "./_stub/vscode";
import { fakeContext } from "./_stub/context";
import { ShortcutStore } from "../model/shortcutStore";
import { runKey } from "../model/heldRunTimes";
import { repairSharedIds } from "../commands/sharedIdRepair";
import { scheduleKey } from "../exec/schedulerFire";
import { scheduleErrors } from "../exec/scheduleErrors";
import type { Shortcut } from "../model/shortcut";
import type { ExtensionContext } from "vscode";

const HELD = "saropaWorkspace.unsavedLastRuns";

let roots: string[];
let context: ExtensionContext;
let store: ShortcutStore;
const configOf = (root: string): string => `${root}/.saropa/saropa-workspace.json`;
// Only the saved fields that these tests read.
type SavedPin = { id: string; label?: string; masked?: boolean };
const pinsIn = (root: string): SavedPin[] =>
  JSON.parse(nodeFs.readFileSync(configOf(root), "utf8")).pins;
const uriOf = (root: string): string => Uri.file(root).toString();
const openFolders = (names: string[]): void =>
  __setWorkspaceFolders(roots.slice(0, names.length).map((root, index) => ({ uri: Uri.file(root), name: names[index], index })));

// Writes each folder's pins and loads a fresh store over them.
async function load(pins: object[][]): Promise<void> {
  for (const [index, root] of roots.entries()) {
    nodeFs.mkdirSync(`${root}/.saropa`, { recursive: true });
    nodeFs.writeFileSync(configOf(root), JSON.stringify({ version: 3, pins: pins[index] ?? [] }));
  }
  context = fakeContext();
  store = new ShortcutStore(context);
  await store.init();
}

beforeEach(() => {
  __resetConfig();
  __setConfig("saropaWorkspace", "recipes.enabled", false);
  __resetWarnings();
  __resetInfo();
  roots = ["one", "two"].map((name) =>
    nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), `sw-safety-${name}-`)).replace(/\\/g, "/")
  );
  openFolders(["f0", "f1"]);
});

afterEach(() => {
  __setWorkspaceFolders(undefined);
  __resetConfig();
  __resetWarnings();
  __resetInfo();
  for (const root of roots) {
    nodeFs.rmSync(root, { recursive: true, force: true });
  }
});

test("a removal or restore for a closed folder returns false and writes nothing", async () => {
  await load([[], [{ id: "p", path: "a.sh", order: 0 }]]);
  const shortcut = store.findShortcut("p")!;
  const folder = store.folderOf(shortcut)!;
  openFolders(["f0"]);
  assert.equal(await store.removeShortcut(shortcut), false);
  assert.equal(await store.restoreShortcut(shortcut, folder), false);
  assert.deepEqual(pinsIn(roots[1]).map((p) => p.id), ["p"]);
  assert.deepEqual(pinsIn(roots[0]), []);
});

test("writes started together all reach the project file", async () => {
  await load([[{ id: "a", path: "a.sh", order: 0 }, { id: "b", path: "b.sh", order: 1 }]]);
  const [a, b] = [store.findShortcut("a")!, store.findShortcut("b")!];
  await Promise.all([
    store.renameShortcut(a, "renamed"),
    store.removeShortcut(b),
    store.addShellShortcut("shell", "echo hi", "project", true),
    store.setMasked(a, true),
  ]);
  const pins = pinsIn(roots[0]);
  assert.deepEqual(pins.map((p) => p.label ?? p.id), ["renamed", "shell"]);
  assert.equal(pins[0].masked, true);
});

test("a captured shortcut never matches a different id at the same path", async () => {
  await load([[{ id: "dup", path: "a.sh", order: 0 }, { id: "dup", path: "a.sh", order: 1 }]]);
  const captured = store.findShortcut("dup")!;
  // The shared id is seen, then both copies are replaced by an unrelated shortcut by hand.
  nodeFs.writeFileSync(configOf(roots[0]), JSON.stringify({ version: 3, pins: [{ id: "new", path: "a.sh" }] }));
  await store.refresh();
  assert.equal(store.sameShortcut(captured), undefined);
});

test("recipe rows of same-named folders keep their own folder", async () => {
  __setConfig("saropaWorkspace", "recipes.enabled", true);
  openFolders(["same", "same"]);
  for (const root of roots) {
    nodeFs.writeFileSync(`${root}/package.json`, JSON.stringify({ scripts: { test: "node t.js" } }));
  }
  const rows = (): Shortcut[] => store.getProjectShortcuts().filter((p) => p.id === "recipe:same:test");
  await load([[], []]);
  // Recipe detection runs after the first paint.
  const end = Date.now() + 10_000;
  while (rows().length < 2 && Date.now() < end) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(rows().map((r) => store.folderOf(r)?.uri.toString()), roots.map(uriOf));
});

test("the schedule error key is the owning folder's even after it closes", async () => {
  await load([[], [{ id: "p", path: "a.sh", order: 0 }]]);
  const shortcut = store.findShortcut("p")!;
  openFolders(["f0"]);
  assert.equal(scheduleKey(store, shortcut), runKey("project", uriOf(roots[1]), "p"));
});

test("a repair moves held run times and errors to the new id, and Undo moves them back", async () => {
  const pin = (order: number) => ({ id: "dup", path: "a.sh", order, schedule: { enabled: true, atTime: "09:00" } });
  await load([[pin(0)], [pin(1)]]);
  const oldKey = runKey("project", uriOf(roots[1]), "dup");
  await context.globalState.update(HELD, { [oldKey]: 4321 });
  scheduleErrors.record(oldKey, "boom");
  const held = (): Record<string, number> => context.globalState.get<Record<string, number>>(HELD) ?? {};
  let newKey = "";
  // The Undo offer is the first point at which the repair is complete.
  __setInfoAnswer((_m, buttons) => {
    if (!buttons.includes("Undo")) {
      return undefined;
    }
    newKey = runKey("project", uriOf(roots[1]), pinsIn(roots[1])[0].id);
    assert.deepEqual([held()[newKey], held()[oldKey]], [4321, undefined]);
    assert.equal(scheduleErrors.get(newKey)?.message, "boom");
    assert.equal(scheduleErrors.get(oldKey), undefined);
    return "Undo";
  });
  await repairSharedIds(store);
  assert.notEqual(newKey, "", "the repair offered Undo");
  assert.deepEqual([held()[oldKey], held()[newKey]], [4321, undefined]);
  assert.equal(scheduleErrors.get(oldKey)?.message, "boom");
  scheduleErrors.clear(oldKey);
});
