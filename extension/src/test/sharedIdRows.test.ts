// Two folders holding a shortcut with one id (a hand-copied project file): each row acts on
// its own folder, a fire time reaches every copy, and clicking one row then the other is two
// single clicks. Driven through a real ShortcutStore over two temp folders.

import { test, beforeEach, afterEach, mock } from "node:test";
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
  __warningMessages,
  __resetHandlers,
  __setInputHandler,
  __setPickHandler,
  workspace,
} from "./_stub/vscode";
import { isMissed } from "../exec/schedule";
import { fakeContext } from "./_stub/context";
import { ShortcutStore } from "../model/shortcutStore";
import { DoubleClickDispatcher } from "../exec/doubleClick";
import { scheduledCopies } from "../exec/schedulerFire";
import { Scheduler } from "../exec/scheduler";
import { buildShortcutItem } from "../views/shortcutTreeNodes";
import type { Shortcut } from "../model/shortcut";
import { runShortcutWithOverrides } from "../commands/shortcutRunPalette";
import { withOneOffExec } from "../commands/retryOverrides";
import { cloneWithResolvedTokens } from "../exec/promptTokens";
import { toBackground } from "../exec/chainRunner";

let roots: string[];
let store: ShortcutStore;

const configOf = (root: string): string => `${root}/.saropa/saropa-workspace.json`;
const lastRunIn = (root: string): number | undefined =>
  JSON.parse(nodeFs.readFileSync(configOf(root), "utf8")).pins[0].schedule.lastRun;
const copies = (): Shortcut[] => store.getProjectShortcuts().filter((p) => p.id === "dup");

beforeEach(async () => {
  __resetConfig();
  __setConfig("saropaWorkspace", "recipes.enabled", false);
  roots = ["one", "two"].map((name) =>
    nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), `sw-rows-${name}-`)).replace(/\\/g, "/")
  );
  for (const [order, root] of roots.entries()) {
    nodeFs.mkdirSync(`${root}/.saropa`);
    const pin = { id: "dup", path: "a.sh", order, schedule: { enabled: true, atTime: "09:00" } };
    nodeFs.writeFileSync(configOf(root), JSON.stringify({ version: 3, pins: [pin] }));
  }
  __setWorkspaceFolders(roots.map((root, index) => ({ uri: Uri.file(root), name: `f${index}`, index })));
  store = new ShortcutStore(fakeContext());
  await store.init();
});

afterEach(() => {
  __setWorkspaceFolders(undefined);
  __resetConfig();
  for (const root of roots) {
    nodeFs.rmSync(root, { recursive: true, force: true });
  }
});

test("each copy of a shared id resolves its file in its own folder", () => {
  const [first, second] = copies();
  assert.equal(store.resolveUri(first)?.fsPath, Uri.joinPath(Uri.file(roots[0]), "a.sh").fsPath);
  assert.equal(store.resolveUri(second)?.fsPath, Uri.joinPath(Uri.file(roots[1]), "a.sh").fsPath);
  assert.equal(store.folderOf(first)?.name, "f0");
});

test("a one-off copy of a shared-id shortcut stays in its own folder", () => {
  // The first copy: a lookup by id names the last folder read, so only it can go wrong.
  const first = copies()[0];
  // Every way a run builds a throwaway copy: remembered prompt values, one-off retry
  // settings, and the forced-background run location.
  const clones = [
    cloneWithResolvedTokens({ ...first, exec: {} }, new Map()),
    withOneOffExec(first, { args: ["--once"] }),
    toBackground(first),
  ];
  const own = Uri.joinPath(Uri.file(roots[0]), "a.sh").fsPath;
  for (const clone of clones) {
    assert.equal(store.resolveUri(clone)?.fsPath, own);
    assert.equal(store.folderOf(clone)?.name, "f0");
  }
});

test("Run with overrides on the first copy resolves the file in the first folder", async () => {
  const first = copies()[0];
  // a.sh does not exist, so the run stops at the missing-file warning and spawns nothing;
  // the recorded path is the one the run would have used.
  const resolved: Array<string | undefined> = [];
  const real = store.resolveUri.bind(store);
  store.resolveUri = (shortcut) => {
    const uri = real(shortcut);
    resolved.push(uri?.fsPath);
    return uri;
  };
  __setPickHandler(async (items) => items.find((i) => (i as { shortcut?: Shortcut }).shortcut === first));
  __setInputHandler(async () => "");
  try {
    await runShortcutWithOverrides(store);
  } finally {
    __resetHandlers();
  }
  assert.equal(resolved[0], Uri.joinPath(Uri.file(roots[0]), "a.sh").fsPath);
});

test("a fire time is saved to every copy, and the outcome only to the folder that ran", async () => {
  const [first] = copies();
  await store.updateShortcutScheduleLastRun(first, 1234, { outcome: "success" });
  assert.deepEqual(roots.map(lastRunIn), [1234, 1234]);
  const outcomes = copies().map((s) => s.schedule?.lastOutcome);
  assert.deepEqual(outcomes, ["success", undefined]);
});

test("the scheduler sees one copy of a shared id", () => {
  assert.deepEqual(scheduledCopies(store), [copies()[0]]);
});

test("clicking one copy then the other opens, and does not run", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const opened: Array<Shortcut | undefined> = [];
  const ran: string[] = [];
  const dispatcher = new DoubleClickDispatcher((_id, row) => opened.push(row), (id) => ran.push(id));
  try {
    const [first, second] = copies();
    dispatcher.activate("dup", first);
    mock.timers.tick(100);
    dispatcher.activate("dup", second);
    mock.timers.tick(1000);
    assert.deepEqual(ran, []);
    assert.deepEqual(opened, [second]);
  } finally {
    dispatcher.dispose();
    mock.timers.reset();
  }
});

// Runs `body` with writes under one root failing, as with a read-only shortcuts file.
async function unwritable(root: string, body: () => Promise<unknown>): Promise<void> {
  const fsApi = workspace.fs as unknown as { writeFile: (uri: { fsPath: string }, data: Uint8Array) => Promise<void> };
  const real = fsApi.writeFile;
  const blocked = Uri.file(root).fsPath;
  fsApi.writeFile = async (uri, data) => {
    if (uri.fsPath.startsWith(blocked)) {
      throw new Error("read-only file");
    }
    await real.call(fsApi, uri, data);
  };
  try {
    await body();
  } finally {
    fsApi.writeFile = real;
  }
}

test("another copy that cannot be saved does not fail the run's own save", async () => {
  await unwritable(roots[1], () => store.updateShortcutScheduleLastRun(copies()[0], 55));
  assert.deepEqual(roots.map(lastRunIn), [55, undefined]);
});

test("the running copy that cannot be saved throws, after the others are saved", async () => {
  await unwritable(roots[0], () =>
    assert.rejects(store.updateShortcutScheduleLastRun(copies()[0], 66), /read-only file/)
  );
  assert.deepEqual(roots.map(lastRunIn), [undefined, 66]);
});

test("timers are armed only from the copy that fires", async () => {
  // The first copy has no timed slot; the second must not lend it one.
  const doc = JSON.parse(nodeFs.readFileSync(configOf(roots[0]), "utf8"));
  doc.pins[0].schedule = { enabled: true, runOnStartup: true };
  nodeFs.writeFileSync(configOf(roots[0]), JSON.stringify(doc));
  await store.refresh();
  const scheduler = new Scheduler(store);
  try {
    scheduler.start();
    assert.equal((scheduler as unknown as { timers: Map<string, unknown> }).timers.size, 0);
  } finally {
    scheduler.dispose();
  }
});

test("auto rows of same-named folders get distinct tree ids and no shared mark", async () => {
  for (const root of roots) {
    nodeFs.writeFileSync(`${root}/README.md`, "x");
  }
  __setConfig("saropaWorkspace", "autoPins.patterns", ["README.md"]);
  __setWorkspaceFolders(roots.map((root, index) => ({ uri: Uri.file(root), name: "same", index })));
  await store.rescan();
  const twins = store.getProjectShortcuts().filter((p) => p.id === "auto:same:README.md");
  const rows = twins.map((s) => buildShortcutItem(store, s));
  assert.equal(new Set(rows.map((r) => r.id)).size, 2);
  assert.ok(rows.every((r) => !String(r.contextValue).includes("SharedId")));
});

test("a write for a folder removed from the workspace is reported and not made", async () => {
  const second = copies()[1];
  const before = nodeFs.readFileSync(configOf(roots[1]), "utf8");
  __resetWarnings();
  // The folder leaves before any refresh, so the object still records it as its owner.
  __setWorkspaceFolders([{ uri: Uri.file(roots[0]), name: "f0", index: 0 }]);
  assert.equal(store.folderOf(second), undefined);
  await store.renameShortcut(second, "renamed");
  assert.equal(nodeFs.readFileSync(configOf(roots[1]), "utf8"), before);
  assert.match(__warningMessages().at(-1)!, /^The folder f1 is no longer in the workspace/);
});

test("a run time that could not be saved is honored by a store started later", async () => {
  const context = fakeContext();
  const first = new ShortcutStore(context);
  await first.init();
  const at = Date.now();
  // Found by id: each folder's config-file example row sorts ahead of the stored shortcuts
  // and has no schedule, so saving its run time writes nothing and cannot fail.
  const scheduled = (from: ShortcutStore): Shortcut => from.getProjectShortcuts().find((p) => p.id === "dup")!;
  await unwritable(roots[0], () =>
    assert.rejects(first.updateShortcutScheduleLastRun(scheduled(first), at), /read-only file/)
  );
  assert.equal(lastRunIn(roots[0]), undefined, "the file could not be written");
  // A new store over the same extension storage stands for a window reload.
  const reloaded = new ShortcutStore(context);
  await reloaded.init();
  const seen = scheduled(reloaded).schedule!;
  assert.equal(seen.lastRun, at);
  assert.equal(isMissed(seen, at), false);
});

test("two saves released by one refresh pass both reach the file", async () => {
  const doc = JSON.parse(nodeFs.readFileSync(configOf(roots[0]), "utf8"));
  doc.pins = ["x", "y"].map((id, order) => ({ id, path: `${id}.sh`, order, schedule: { enabled: true, atTime: "09:00" } }));
  nodeFs.writeFileSync(configOf(roots[0]), JSON.stringify(doc));
  await store.refresh();
  const [x, y] = ["x", "y"].map((id) => store.findShortcut(id)!);
  const refreshing = store.refresh();
  await Promise.all([store.updateShortcutScheduleLastRun(x, 11), store.updateShortcutScheduleLastRun(y, 22), refreshing]);
  const saved = JSON.parse(nodeFs.readFileSync(configOf(roots[0]), "utf8")).pins;
  assert.deepEqual(saved.map((p: Shortcut) => p.schedule?.lastRun), [11, 22]);
});
