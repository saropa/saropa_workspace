// Tests for the folder/file watch engine: the silent first baseline, the startup scan for files that
// arrived while the window was closed, live watchers with a debounce, the project scope rules,
// store changes, scan errors and disposal. Folders are real temporary folders; timers are mocked.

import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import {
  __fileWatchers, __fireHostEvent, __resetHosts, __infoMessages, __resetInfo, __setInfoAnswer, __openedDocuments,
  __resetOpenedDocuments, __setWorkspaceFolders, __setTabGroups, __setVisibleEditors, __fireWindowState, __setConfig, __resetConfig, Uri,
} from "./_stub/vscode";
import { TabInputText } from "./_stub/vscodeTypes";
import { fakeContext } from "./_stub/context";
import { FolderWatchEngine } from "../exec/folderWatchEngine";
import { FolderWatchStore, type FolderWatch } from "../model/folderWatch";
import { createFsFixture, type FsFixture } from "./fsFixture";
import { settle } from "./settle";
import { l10n } from "../i18n/l10n";

let fx: FsFixture;
let store: FolderWatchStore;
let engine: FolderWatchEngine | undefined;
let log: string[];
let seq = 0;

const output = { appendLine: (line: string): void => void log.push(line) } as never;

function folderWatch(over: Partial<FolderWatch> = {}): FolderWatch {
  return { id: `w${++seq}`, target: `${fx.dir}/watched`, isFile: false, mode: "new", enabled: true, ...over };
}
const start = (): FolderWatchEngine => (engine = new FolderWatchEngine(store, output));
const unseen = (id: string): string[] => store.getUnseen(id);
const idle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  fx = createFsFixture("sw-fwengine-");
  nodeFs.mkdirSync(`${fx.dir}/watched`);
  store = new FolderWatchStore(fakeContext());
  log = [];
  engine = undefined;
});

afterEach(() => {
  engine?.dispose();
  mock.timers.reset();
  fx.remove();
  __resetHosts();
  __resetInfo();
  __resetOpenedDocuments();
  __fireWindowState(true);
  __resetConfig();
});

test("the first scan of a watch records its files as the baseline without announcing them", async () => {
  fx.write("watched/a.md", "1");
  const watch = await store.add(folderWatch());
  start().runStartupScan();
  mock.timers.tick(1499);
  assert.equal(store.getBaseline(watch.id), undefined);
  mock.timers.tick(1);
  await settle(() => store.getBaseline(watch.id) !== undefined);
  assert.deepEqual(Object.keys(store.getBaseline(watch.id)!), ["a.md"]);
  assert.deepEqual(__infoMessages(), []);
  assert.deepEqual(unseen(watch.id), []);
});

test("files that arrived while the window was closed are announced at startup and counted as unseen", async () => {
  fx.write("watched/a.md", "1");
  const watch = await store.add(folderWatch({ label: "Bugs" }));
  await store.setBaseline(watch.id, { "a.md": nodeFs.statSync(`${fx.dir}/watched/a.md`).mtimeMs });
  fx.write("watched/b.md", "2");
  fx.write("watched/c.md", "3");
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFilesStartup", { count: 2, label: "Bugs", files: "b.md, c.md" })]);
  assert.deepEqual(unseen(watch.id).sort(), ["b.md", "c.md"]);
  assert.deepEqual(Object.keys(store.getBaseline(watch.id)!).sort(), ["a.md", "b.md", "c.md"]);
});

test("the startup message opens the first new file when the Open button is chosen", async () => {
  const watch = await store.add(folderWatch());
  await store.setBaseline(watch.id, {});
  fx.write("watched/sub/z.md", "1");
  __setInfoAnswer((_m, buttons) => buttons[0]);
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __openedDocuments().length === 1);
  assert.deepEqual(__openedDocuments(), [`${fx.dir}/watched/sub/z.md`]);
});

test("Dismiss on the startup message clears those files from the unseen count and keeps the watch enabled", async () => {
  const watch = await store.add(folderWatch());
  await store.setBaseline(watch.id, {});
  fx.write("watched/z.md", "1");
  __setInfoAnswer((_m, buttons) => buttons.find((b) => b === l10n("folderWatch.dismiss")));
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => unseen(watch.id).length === 0 && __infoMessages().length === 1);
  assert.equal(store.find(watch.id)?.enabled, true);
  assert.equal(store.find(watch.id)?.mutedUntil, undefined);
});

test("Mute 1 hour sets mutedUntil about an hour ahead and confirms it by naming the watch", async () => {
  const watch = await store.add(folderWatch({ label: "Bugs" }));
  await store.setBaseline(watch.id, {});
  fx.write("watched/z.md", "1");
  __setInfoAnswer((_m, buttons) => buttons.find((b) => b === l10n("folderWatch.muteHour")));
  const before = Date.now();
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => store.find(watch.id)?.mutedUntil !== undefined);
  const until = store.find(watch.id)?.mutedUntil ?? 0;
  assert.equal(until >= before + 3_600_000 && until <= Date.now() + 3_600_000, true);
  await settle(() => __infoMessages().some((m) => m.startsWith("Alerts for Bugs are muted until")));
  assert.deepEqual(unseen(watch.id), ["z.md"]);
});

test("a muted watch still counts new files as unseen but shows no message", async () => {
  const watch = await store.add(folderWatch({ mutedUntil: Date.now() + 3_600_000 }));
  await store.setBaseline(watch.id, {});
  fx.write("watched/z.md", "1");
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => unseen(watch.id).length === 1);
  await idle();
  assert.deepEqual(__infoMessages(), []);
});

test("an expired mute no longer suppresses the message", async () => {
  const watch = await store.add(folderWatch({ mutedUntil: Date.now() - 1 }));
  await store.setBaseline(watch.id, {});
  fx.write("watched/z.md", "1");
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __infoMessages().length === 1);
});

test("a live watcher is armed for each enabled watch on the folder with the watch glob", async () => {
  const a = await store.add(folderWatch({ glob: "*.md" }));
  await store.add(folderWatch({ target: `${fx.dir}/watched/other`, enabled: false }));
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __fileWatchers().length === 1);
  assert.deepEqual([__fileWatchers()[0].base, __fileWatchers()[0].pattern], [`${fx.dir}/watched`, "*.md"]);
  assert.equal(store.getBaseline(a.id) !== undefined, true);
});

test("a watch with no glob watches every file under its folder", async () => {
  await store.add(folderWatch());
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __fileWatchers().length === 1);
  assert.equal(__fileWatchers()[0].pattern, "**/*");
});

test("a file watch is pinned to its own name in its parent folder", async () => {
  fx.write("watched/notes.txt", "1");
  await store.add(folderWatch({ target: `${fx.dir}/watched/notes.txt`, isFile: true }));
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __fileWatchers().length === 1);
  assert.deepEqual([__fileWatchers()[0].base, __fileWatchers()[0].pattern], [`${fx.dir}/watched`, "notes.txt"]);
});

test("a burst of file events is rescanned once after the debounce and announced as a live change", async () => {
  const watch = await store.add(folderWatch());
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __fileWatchers().length === 1);
  fx.write("watched/new1.md", "1");
  fx.write("watched/new2.md", "2");
  const watcher = __fileWatchers()[0];
  watcher.created.fire(1);
  mock.timers.tick(300);
  watcher.changed.fire(1);
  mock.timers.tick(300);
  watcher.created.fire(1);
  mock.timers.tick(499);
  await idle();
  assert.deepEqual(__infoMessages(), []);
  mock.timers.tick(1);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFiles", { count: 2, label: "watched", files: "new1.md, new2.md" })]);
  assert.deepEqual(unseen(watch.id).sort(), ["new1.md", "new2.md"]);
});

/** The text tab of a file in the watched folder. */
const textTab = (name: string) => ({ input: new TabInputText(Uri.file(`${fx.dir}/watched/${name}`)) });
/** An editor group showing a file of the watched folder. */
const tabOn = (name: string, viewColumn = 1) => {
  const tab = textTab(name);
  return { viewColumn, tabs: [tab], activeTab: tab };
};
/** An editor group holding files only in background tabs, behind an unrelated active one. */
const behind = (...names: string[]) => {
  const front = textTab("front.txt");
  return { viewColumn: 1, tabs: [front, ...names.map(textTab)], activeTab: front };
};
/** The output line for a watched file cleared from the unseen count because it is open. */
const clearedLine = (name: string, label = "watched"): string =>
  l10n("folderWatch.openCleared", { file: Uri.file(nodePath.join(`${fx.dir}/watched`, name)).fsPath, label });

/** Counts the unseen-count repaint signals from this point on. */
function countChanges(): () => number {
  let fired = 0;
  store.onDidChangeCounts(() => void fired++);
  return () => fired;
}

/** Starts the engine on an empty watched folder and waits for its live watcher and baseline. */
async function startLive(): Promise<FolderWatch> {
  const watch = await store.add(folderWatch());
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __fileWatchers().length === 1 && store.getBaseline(watch.id) !== undefined);
  return watch;
}

test("a new file opened before the debounce fires is not announced, then or on a later scan", async () => {
  const watch = await startLive();
  const counts = countChanges();
  fx.write("watched/new.md", "1");
  __fileWatchers()[0].created.fire(1);
  // No tab existed when the watcher fired; it appears while the debounce is pending.
  __setTabGroups([tabOn("new.md")]);
  mock.timers.tick(500);
  // Two count changes: recorded as unseen, then cleared because it is open.
  await settle(() => counts() === 2);
  await idle();
  assert.deepEqual(unseen(watch.id), []);
  assert.deepEqual(__infoMessages(), []);
  // Closing the tab and rescanning must not bring the announcement back.
  __setTabGroups([]);
  fx.write("watched/other.md", "2");
  __fileWatchers()[0].created.fire(1);
  mock.timers.tick(500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFiles", { count: 1, label: "watched", files: "other.md" })]);
});

test("open files in any tab group or editor are left out of the message and the unseen count", async () => {
  const watch = await store.add(folderWatch());
  await store.setBaseline(watch.id, {});
  for (const name of ["a.md", "b.md", "c.md", "d.md"]) {
    fx.write(`watched/${name}`, "1");
  }
  __setTabGroups([tabOn("a.md"), tabOn("c.md", 2)]);
  __setVisibleEditors([{ document: { uri: Uri.file(`${fx.dir}/watched/d.md`) } } as never]);
  __setInfoAnswer((_m, buttons) => buttons.find((b) => b === l10n("folderWatch.dismiss")));
  // Left unseen by an earlier alert: Dismiss covers only the files its own message named.
  await store.addUnseen(watch.id, ["older.md"]);
  const counts = countChanges();
  start().runStartupScan();
  mock.timers.tick(1500);
  // Recorded, then the open ones cleared, then Dismiss clears the one named.
  await settle(() => counts() === 3);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFilesStartup", { count: 1, label: "watched", files: "b.md" })]);
  assert.deepEqual(unseen(watch.id), ["older.md"]);
});

test("every file of a three-way merge editor tab counts as open", async () => {
  const watch = await store.add(folderWatch());
  await store.setBaseline(watch.id, {});
  const names = ["base.md", "one.md", "two.md", "result.md", "shut.md"];
  for (const name of names) {
    fx.write(`watched/${name}`, "1");
  }
  // The merge input class is not in the typed API; only its shape is read.
  const [base, input1, input2, result] = names.map((name) => Uri.file(`${fx.dir}/watched/${name}`));
  __setTabGroups([{ viewColumn: 1, tabs: [{ input: { base, input1, input2, result } }] }]);
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFilesStartup", { count: 1, label: "watched", files: "shut.md" })]);
});

test("a failure to mark open files as seen is logged and the other files are still announced", async () => {
  const watch = await store.add(folderWatch());
  await store.setBaseline(watch.id, {});
  fx.write("watched/open.md", "1");
  fx.write("watched/shut.md", "2");
  __setTabGroups([tabOn("open.md")]);
  store.markSeenMany = (): Promise<void> => Promise.reject(new Error("disk full"));
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFilesStartup", { count: 1, label: "watched", files: "shut.md" })]);
  const failed = Uri.file(nodePath.join(`${fx.dir}/watched`, "open.md")).fsPath;
  assert.equal(log.includes(l10n("folderWatch.markSeenError", { label: "watched", files: failed, error: "disk full" })), true);
  // Left out of the alert but not cleared: logged as suppressed, never as cleared.
  const file = Uri.file(nodePath.join(`${fx.dir}/watched`, "open.md")).fsPath;
  assert.equal(log.includes(l10n("folderWatch.openSuppressed", { file, label: "watched" })), true);
  assert.equal(log.includes(clearedLine("open.md")), false);
});

test("a file on either side of a diff tab counts as open", async () => {
  const watch = await store.add(folderWatch());
  await store.setBaseline(watch.id, {});
  for (const name of ["left.md", "right.md", "shut.md"]) {
    fx.write(`watched/${name}`, "1");
  }
  // Only the tab input's shape matters, so a plain object stands in for a text or notebook diff.
  // The left side is covered separately from the right: reading just `modified` would miss it.
  const diff = { original: Uri.file(`${fx.dir}/watched/left.md`), modified: Uri.file(`${fx.dir}/watched/right.md`) };
  __setTabGroups([{ viewColumn: 1, tabs: [{ input: diff }] }]);
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFilesStartup", { count: 1, label: "watched", files: "shut.md" })]);
});

test("a changed file in a background tab is announced and counted, and clears when its tab is activated", async () => {
  fx.write("watched/c.md", "1");
  const watch = await store.add(folderWatch({ mode: "changed" }));
  // An old baseline time makes the file read as changed rather than new.
  await store.setBaseline(watch.id, { "c.md": 1 });
  __setTabGroups([behind("c.md")]);
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.changedFilesStartup", { count: 1, label: "watched", files: "c.md" })]);
  __fireHostEvent("tabsChanged", {});
  await idle();
  assert.deepEqual(unseen(watch.id), ["c.md"]);
  assert.deepEqual(log, []);
  __setTabGroups([tabOn("c.md")]);
  __fireHostEvent("tabsChanged", {});
  await settle(() => log.length === 1);
  assert.deepEqual(unseen(watch.id), []);
  assert.deepEqual(log, [clearedLine("c.md")]);
});

test("a changed file on screen in a second group's diff shows no message and logs the clear", async () => {
  fx.write("watched/c.md", "1");
  const watch = await store.add(folderWatch({ mode: "changed" }));
  await store.setBaseline(watch.id, { "c.md": 1 });
  const diff = { input: { original: Uri.file(`${fx.dir}/watched/c.md`), modified: Uri.file(`${fx.dir}/other.md`) } };
  __setTabGroups([behind(), { viewColumn: 2, tabs: [diff], activeTab: diff }]);
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => log.length === 1);
  await idle();
  assert.deepEqual(log, [clearedLine("c.md")]);
  assert.deepEqual(unseen(watch.id), []);
  assert.deepEqual(__infoMessages(), []);
});

test("restored background tabs clear a pending new file at startup but never a pending change", async () => {
  const watch = await store.add(folderWatch({ enabled: false }));
  await store.addUnseen(watch.id, ["n.md", "c.md"], ["n.md"]);
  __setTabGroups([behind("n.md", "c.md")]);
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => log.length === 1);
  __fireHostEvent("tabsChanged", {});
  __fireHostEvent("visibleEditorsChanged", {});
  await idle();
  assert.deepEqual(unseen(watch.id), ["c.md"]);
  assert.deepEqual(log, [clearedLine("n.md")]);
});

test("a new file that changes again before being seen needs to be on screen to clear", async () => {
  const watch = await store.add(folderWatch());
  await store.addUnseen(watch.id, ["a.md"], ["a.md"]);
  await store.addUnseen(watch.id, ["a.md"]);
  assert.deepEqual(store.getUnseenNew(watch.id), []);
  start();
  __setTabGroups([behind("a.md")]);
  __fireHostEvent("tabsChanged", {});
  await idle();
  assert.deepEqual(unseen(watch.id), ["a.md"]);
  assert.deepEqual(log, []);
});

test("a changed file shown only with unsaved edits is announced and stays unseen", async () => {
  fx.write("watched/c.md", "1");
  fx.write("watched/d.md", "1");
  const watch = await store.add(folderWatch({ mode: "changed" }));
  await store.setBaseline(watch.id, { "c.md": 1, "d.md": 1 });
  const dirty = { ...textTab("c.md"), isDirty: true };
  __setTabGroups([{ viewColumn: 1, tabs: [dirty], activeTab: dirty }]);
  __setVisibleEditors([{ document: { uri: Uri.file(`${fx.dir}/watched/d.md`), isDirty: true } } as never]);
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.changedFilesStartup", { count: 2, label: "watched", files: "c.md, d.md" })]);
  assert.deepEqual(unseen(watch.id).sort(), ["c.md", "d.md"]);
  assert.deepEqual(log, []);
});

test("a pending change written again as a new file still has to be on screen", async () => {
  const watch = await store.add(folderWatch());
  await store.setBaseline(watch.id, {});
  // Pending as a change, then deleted and regenerated: the scan reads it as added.
  await store.addUnseen(watch.id, ["c.md"]);
  fx.write("watched/c.md", "2");
  __setTabGroups([behind("c.md")]);
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFilesStartup", { count: 1, label: "watched", files: "c.md" })]);
  assert.deepEqual([unseen(watch.id), store.getUnseenNew(watch.id)], [["c.md"], []]);
});

test("tabs that change while a clear is being saved are read again for the next watch", async () => {
  const folder = await store.add(folderWatch());
  const file = await store.add(folderWatch({ target: `${fx.dir}/watched/a.md`, isFile: true, mode: "changed" }));
  await store.addUnseen(folder.id, ["a.md"]);
  await store.addUnseen(file.id, ["a.md"]);
  const save = store.markSeenMany.bind(store);
  store.markSeenMany = (id: string, paths: string[]): Promise<void> => {
    const saved = save(id, paths);
    // The user switches away while the write is pending.
    __setTabGroups([behind("a.md")]);
    return saved;
  };
  start();
  __setTabGroups([tabOn("a.md")]);
  __fireHostEvent("tabsChanged", {});
  await settle(() => log.length === 1);
  await idle();
  assert.deepEqual([unseen(folder.id), unseen(file.id)], [[], ["a.md"]]);
});

test("a changed file in an unfocused window clears only when the window gets the focus", async () => {
  const watch = await store.add(folderWatch());
  await store.addUnseen(watch.id, ["c.md"]);
  start();
  __fireWindowState(false);
  __setTabGroups([tabOn("c.md")]);
  __fireHostEvent("tabsChanged", {});
  await idle();
  assert.deepEqual(unseen(watch.id), ["c.md"]);
  __fireWindowState(true);
  await settle(() => unseen(watch.id).length === 0);
});

test("a merge editor's base file counts as open but not as on screen", async () => {
  const watch = await store.add(folderWatch());
  await store.addUnseen(watch.id, ["base.md", "result.md", "new.md"], ["new.md"]);
  const at = (name: string) => Uri.file(`${fx.dir}/watched/${name}`);
  const merge = { input: { base: at("base.md"), input1: at("one.md"), input2: at("two.md"), result: at("result.md") } };
  const added = { input: { base: at("new.md"), input1: at("one.md"), input2: at("two.md"), result: at("result.md") } };
  start();
  __setTabGroups([{ viewColumn: 1, tabs: [added, merge], activeTab: merge }]);
  __fireHostEvent("tabsChanged", {});
  await settle(() => unseen(watch.id).length === 1);
  assert.deepEqual(unseen(watch.id), ["base.md"]);
});

test("one watch failing to save its clear does not stop the others", async () => {
  const broken = await store.add(folderWatch({ label: "Broken" }));
  const fine = await store.add(folderWatch({ target: `${fx.dir}/watched/a.md`, isFile: true, mode: "changed" }));
  await store.addUnseen(broken.id, ["a.md"]);
  await store.addUnseen(fine.id, ["a.md"]);
  const save = store.markSeenMany.bind(store);
  store.markSeenMany = (id: string, paths: string[]): Promise<void> =>
    id === broken.id ? Promise.reject(new Error("disk full")) : save(id, paths);
  start();
  __setTabGroups([tabOn("a.md")]);
  __fireHostEvent("tabsChanged", {});
  await settle(() => unseen(fine.id).length === 0 && log.length === 2);
  const files = Uri.file(nodePath.join(`${fx.dir}/watched`, "a.md")).fsPath;
  assert.equal(log[0], l10n("folderWatch.markSeenError", { label: "Broken", files, error: "disk full" }));
});

/** Sets the mark-as-seen setting and raises the configuration change it causes. */
function setMarkSeen(on: boolean): void {
  __setConfig("saropaWorkspace", "folderWatch.markSeenOnOpen", on);
  __fireHostEvent("configChanged", { affectsConfiguration: (s: string) => s === "saropaWorkspace.folderWatch.markSeenOnOpen" });
}

test("with marking as seen off, files already had are not announced, stay counted and are logged only as left out", async () => {
  setMarkSeen(false);
  fx.write("watched/c.md", "1");
  const watch = await store.add(folderWatch({ mode: "changed" }));
  await store.setBaseline(watch.id, { "c.md": 1 });
  fx.write("watched/n.md", "1");
  fx.write("watched/shut.md", "1");
  __setTabGroups([tabOn("c.md"), tabOn("n.md", 2)]);
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFilesStartup", { count: 1, label: "watched", files: "shut.md" })]);
  __fireHostEvent("tabsChanged", {});
  __fireHostEvent("visibleEditorsChanged", {});
  __fireWindowState(true);
  await idle();
  assert.deepEqual(unseen(watch.id).sort(), ["c.md", "n.md", "shut.md"]);
  const leftOut = (name: string): string =>
    l10n("folderWatch.openSuppressed", { file: Uri.file(nodePath.join(`${fx.dir}/watched`, name)).fsPath, label: "watched" });
  assert.deepEqual([...log].sort(), [leftOut("c.md"), leftOut("n.md")].sort());
});

test("turning marking as seen back on clears what is already had, without any other event", async () => {
  setMarkSeen(false);
  const watch = await store.add(folderWatch());
  await store.addUnseen(watch.id, ["a.md", "b.md"]);
  __setTabGroups([tabOn("a.md")]);
  start();
  __fireHostEvent("tabsChanged", {});
  await idle();
  assert.deepEqual([unseen(watch.id), log], [["a.md", "b.md"], []]);
  // A change to some other setting does not trigger a pass.
  __setConfig("saropaWorkspace", "folderWatch.markSeenOnOpen", true);
  __fireHostEvent("configChanged", { affectsConfiguration: () => false });
  await idle();
  assert.deepEqual(unseen(watch.id), ["a.md", "b.md"]);
  setMarkSeen(true);
  await settle(() => log.length === 1);
  assert.deepEqual([unseen(watch.id), log], [["b.md"], [clearedLine("a.md")]]);
});

test("a watched file that is already open shows no message", async () => {
  fx.write("watched/notes.txt", "1");
  const watch = await store.add(folderWatch({ target: `${fx.dir}/watched/notes.txt`, isFile: true, mode: "changed" }));
  await store.setBaseline(watch.id, {});
  __setTabGroups([tabOn("notes.txt")]);
  const counts = countChanges();
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => counts() === 2);
  await idle();
  assert.deepEqual(unseen(watch.id), []);
  assert.deepEqual(__infoMessages(), []);
});

test("opening an unseen file later clears it from every watch that lists it and signals a repaint", async () => {
  const folder = await store.add(folderWatch());
  const file = await store.add(folderWatch({ target: `${fx.dir}/watched/a.md`, isFile: true, mode: "changed" }));
  const repo = await store.add({ id: "repoKeys", target: "bad", kind: "repo", isFile: false, mode: "new", enabled: false });
  await store.addUnseen(folder.id, ["a.md", "b.md"]);
  await store.addUnseen(file.id, ["a.md"]);
  await store.addUnseen(repo.id, ["issue:1"]);
  start();
  const counts = countChanges();
  __setTabGroups([tabOn("a.md", 2)]);
  __fireHostEvent("tabsChanged", {});
  await settle(() => counts() === 2);
  assert.deepEqual([unseen(folder.id), unseen(file.id), unseen(repo.id)], [["b.md"], [], ["issue:1"]]);
});

test("a visible editor without a tab also clears its file, and nothing is cleared after dispose", async () => {
  const watch = await store.add(folderWatch());
  await store.addUnseen(watch.id, ["a.md", "b.md"]);
  const running = start();
  __setVisibleEditors([{ document: { uri: Uri.file(`${fx.dir}/watched/a.md`) } } as never]);
  __fireHostEvent("visibleEditorsChanged", {});
  await settle(() => unseen(watch.id).length === 1);
  running.dispose();
  __setTabGroups([tabOn("b.md")]);
  __fireHostEvent("tabsChanged", {});
  __fireHostEvent("visibleEditorsChanged", {});
  await idle();
  assert.deepEqual(unseen(watch.id), ["b.md"]);
});

test("a file left unseen and restored as a tab is cleared by the startup pass, not at construction", async () => {
  const watch = await store.add(folderWatch({ enabled: false }));
  await store.addUnseen(watch.id, ["a.md"]);
  __setTabGroups([tabOn("a.md")]);
  const running = start();
  await idle();
  assert.deepEqual(unseen(watch.id), ["a.md"]);
  running.runStartupScan();
  mock.timers.tick(1500);
  await settle(() => unseen(watch.id).length === 0);
});

test("changed mode also reports a file whose time moved forward, in a mixed message", async () => {
  fx.write("watched/old.md", "1");
  const watch = await store.add(folderWatch({ mode: "changed" }));
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __fileWatchers().length === 1);
  const future = new Date(Date.now() + 60_000);
  nodeFs.utimesSync(`${fx.dir}/watched/old.md`, future, future);
  fx.write("watched/fresh.md", "2");
  __fileWatchers()[0].changed.fire(1);
  mock.timers.tick(500);
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.mixedFiles", { added: 1, changed: 1, label: "watched", files: "fresh.md, old.md" })]);
  assert.deepEqual(unseen(watch.id).sort(), ["fresh.md", "old.md"]);
});

test("a deletion alone updates the baseline but announces nothing", async () => {
  fx.write("watched/gone.md", "1");
  const watch = await store.add(folderWatch());
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => __fileWatchers().length === 1);
  nodeFs.rmSync(`${fx.dir}/watched/gone.md`);
  __fileWatchers()[0].deleted.fire(1);
  mock.timers.tick(500);
  await settle(() => Object.keys(store.getBaseline(watch.id) ?? { x: 1 }).length === 0);
  assert.deepEqual(__infoMessages(), []);
});

test("a watch outside every open project is silent unless it is shared into the project or global", async () => {
  const outside = nodeFs.mkdtempSync(`${fx.dir}-outside-`);
  try {
    const local = await store.add(folderWatch({ target: outside }));
    const shared = await store.add(folderWatch({ target: `${outside}/shared`, alertScopes: [fx.dir] }));
    const everywhere = await store.add(folderWatch({ target: `${outside}/global`, global: true }));
    nodeFs.mkdirSync(`${outside}/shared`);
    nodeFs.mkdirSync(`${outside}/global`);
    start().runStartupScan();
    mock.timers.tick(1500);
    await settle(() => store.getBaseline(shared.id) !== undefined && store.getBaseline(everywhere.id) !== undefined);
    assert.equal(store.getBaseline(local.id), undefined);
    assert.deepEqual(__fileWatchers().map((w) => w.base).sort(), [`${outside}/global`, `${outside}/shared`]);
  } finally {
    nodeFs.rmSync(outside, { recursive: true, force: true });
  }
});

test("adding a watch while running arms it and seeds its baseline; removing or disabling it drops the watcher", async () => {
  start();
  const watch = await store.add(folderWatch());
  await settle(() => store.getBaseline(watch.id) !== undefined);
  assert.equal(__fileWatchers().length, 1);
  assert.equal(__fileWatchers()[0].disposed, false);
  await store.update(watch.id, { enabled: false });
  assert.equal(__fileWatchers()[0].disposed, true);
  await store.update(watch.id, { enabled: true });
  assert.equal(__fileWatchers().length, 2);
  await store.remove(watch.id);
  assert.equal(__fileWatchers()[1].disposed, true);
});

test("an event for a watch disabled before the debounce fires is not scanned", async () => {
  start();
  const watch = await store.add(folderWatch());
  await settle(() => __fileWatchers().length === 1);
  await settle(() => store.getBaseline(watch.id) !== undefined);
  fx.write("watched/late.md", "1");
  __fileWatchers()[0].created.fire(1);
  await store.update(watch.id, { enabled: false });
  mock.timers.tick(1000);
  await idle();
  assert.deepEqual(__infoMessages(), []);
});

test("a watch whose folder is gone logs the error, keeps its baseline and announces nothing", async () => {
  const watch = await store.add(folderWatch({ label: "Reports" }));
  await store.setBaseline(watch.id, { "a.md": 1 });
  nodeFs.rmSync(`${fx.dir}/watched`, { recursive: true });
  start().runStartupScan();
  mock.timers.tick(1500);
  await settle(() => log.length === 1);
  assert.match(log[0], /^\[Watch\] Could not scan Reports: ENOENT/);
  assert.deepEqual(store.getBaseline(watch.id), { "a.md": 1 });
  assert.deepEqual(__infoMessages(), []);
});

test("adding or removing a project folder rescans the watches", async () => {
  const watch = await store.add(folderWatch());
  await store.setBaseline(watch.id, {});
  start();
  fx.write("watched/arrived.md", "1");
  __fireHostEvent("foldersChanged", {});
  await settle(() => __infoMessages().length === 1);
  assert.deepEqual(__infoMessages(), [l10n("folderWatch.newFilesStartup", { count: 1, label: "watched", files: "arrived.md" })]);
});

test("a repo watch with an invalid slug logs a scan error and has no cached items", async () => {
  const running = start();
  const watch = await store.add({ id: "repo1", target: "not-a-slug", kind: "repo", isFile: false, mode: "new", enabled: true, global: true });
  await settle(() => log.length === 1);
  assert.match(log[0], /Could not scan .*invalid repo slug: not-a-slug/);
  assert.deepEqual(running.getCachedRepoItems(watch.id), []);
  // A failed fetch is not a poll: the HubGrid panel must not call this repo empty.
  assert.equal(running.hasPolledRepo(watch.id), false);
  assert.equal(__fileWatchers().length, 0);
});

test("a failed repo scan records its error and signals listeners, a refresh rescans, and removing the watch clears it", async () => {
  const running = start();
  let signals = 0;
  running.onDidScanRepo(() => void signals++);
  const watch = await store.add({ id: "repo3", target: "not-a-slug", kind: "repo", isFile: false, mode: "new", enabled: true, global: true });
  await settle(() => log.length === 1);
  assert.match(running.getRepoScanError(watch.id)?.message ?? "", /invalid repo slug: not-a-slug/);
  // Not a GitHub refusal, so there is no reset time to show.
  assert.equal(running.getRepoScanError(watch.id)?.resetAt, undefined);
  assert.equal(signals, 1);
  await running.refreshRepoWatches();
  assert.equal(log.length, 2);
  assert.equal(signals, 2);
  await store.remove(watch.id);
  assert.equal(running.getRepoScanError(watch.id), undefined);
});

test("a folder watch scan neither records a repo error nor signals the repo listeners", async () => {
  const running = start();
  let signals = 0;
  running.onDidScanRepo(() => void signals++);
  const watch = await store.add(folderWatch());
  await settle(() => store.getBaseline(watch.id) !== undefined);
  assert.equal(signals, 0);
  assert.equal(running.getRepoScanError(watch.id), undefined);
});

test("the repo poll runs every five minutes and keeps re-arming itself", async () => {
  start();
  await store.add({ id: "repo2", target: "bad", kind: "repo", isFile: false, mode: "new", enabled: true, global: true });
  await settle(() => log.length === 1);
  mock.timers.tick(5 * 60_000 - 1);
  await idle();
  assert.equal(log.length, 1);
  mock.timers.tick(1);
  await settle(() => log.length === 2);
  mock.timers.tick(5 * 60_000);
  await settle(() => log.length === 3);
});

test("after dispose the startup timer, the watchers and the store listeners are gone", async () => {
  const running = start();
  const watch = await store.add(folderWatch());
  await settle(() => __fileWatchers().length === 1);
  running.runStartupScan();
  running.dispose();
  assert.equal(__fileWatchers()[0].disposed, true);
  fx.write("watched/after.md", "1");
  mock.timers.tick(10_000);
  await idle();
  await store.update(watch.id, { label: "renamed" });
  __fireHostEvent("foldersChanged", {});
  await idle();
  assert.equal(__fileWatchers().length, 1);
  assert.deepEqual(__infoMessages(), []);
});

test("starting a startup scan after dispose does nothing", async () => {
  const watch = await store.add(folderWatch());
  const running = start();
  running.dispose();
  running.runStartupScan();
  mock.timers.tick(10_000);
  await idle();
  assert.equal(store.getBaseline(watch.id), undefined);
});
