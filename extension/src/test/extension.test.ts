// Tests for the extension entry point: activation against the stub, the commands and views it
// registers (every declared one, none twice), the public API it returns, the click wiring, the
// per-shortcut clean-up on removal, and that disposing everything leaves no live watcher behind.

import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import {
  Uri, __registeredCommands, __setConfig, __resetConfig, __resetHosts, __resetInfo, __resetWarnings, __resetHandlers,
  __resetWebviewPanels, __resetRecordedCommands, __recordedCommands, __treeViews, __providerRegistrations, __fileWatchers,
  __statusBarItems, __resetOpenedDocuments, __externalOpens, __infoMessages,
} from "./_stub/vscode";
import { settle as settleUntil } from "./settle";
import { RATE_USE_COUNT_KEY, RATE_DEFERRED_KEY } from "../activation/ratePrompt";
import { l10n } from "../i18n/l10n";
import { registrarContext, captureRegistrations, duplicateIds, declaredCommandIds } from "./registrarCheck";
import { createFsFixture, type FsFixture } from "./fsFixture";
import { activate, deactivate, type WorkspaceApi } from "../extension";
import { runOutputs } from "../exec/runOutputs";
import { promptMemory } from "../exec/promptMemory";

let fx: FsFixture;
let context: ReturnType<typeof registrarContext>;
let api: WorkspaceApi;
let ids: string[];

const run = (id: string, ...args: unknown[]): Promise<unknown> =>
  Promise.resolve(__registeredCommands().get(`saropaWorkspace.${id}`)!(...args));
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const declaredViews = (): string[] => {
  const file = nodePath.join(__dirname, "..", "..", "package.json");
  const pkg = JSON.parse(nodeFs.readFileSync(file, "utf8")) as { contributes: { views: Record<string, Array<{ id: string }>> } };
  return Object.values(pkg.contributes.views).flat().map((v) => v.id);
};

beforeEach(async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  __resetConfig();
  __setConfig("saropaWorkspace", "recipes.enabled", false);
  fx = createFsFixture("sw-activate-");
  context = Object.assign(registrarContext(), {
    extensionUri: Uri.file(fx.dir),
    extensionPath: fx.dir,
    globalStorageUri: Uri.file(`${fx.dir}/global`),
  });
  __resetRecordedCommands();
  __resetOpenedDocuments();
  ids = captureRegistrations(() => {
    void activate(context).then((a) => (api = a));
  });
  await settle();
  await settle();
});

afterEach(() => {
  for (const s of context.subscriptions) {
    try {
      s.dispose();
    } catch {
      // a disposable that was already disposed by the test
    }
  }
  mock.timers.reset();
  __resetConfig();
  __resetHosts();
  __resetInfo();
  __resetWarnings();
  __resetHandlers();
  __resetWebviewPanels();
  fx.remove();
});

test("activation registers every declared command, and no command twice", () => {
  const registered = new Set(ids);
  assert.deepEqual(declaredCommandIds().filter((id) => !registered.has(id)), []);
  assert.deepEqual(duplicateIds(ids), []);
});

test("the commands registered beyond the declared ones are the internal ones that recipes, links and drops run by id", () => {
  const declared = new Set(declaredCommandIds());
  assert.deepEqual(ids.filter((id) => !declared.has(id)).sort(), [
    "saropaWorkspace.recipe.branchAge",
    "saropaWorkspace.recipe.brokenLinks",
    "saropaWorkspace.recipe.changelogCheck",
    "saropaWorkspace.recipe.ciStatus",
    "saropaWorkspace.recipe.guardProject",
    "saropaWorkspace.recipe.largeNewFiles",
    "saropaWorkspace.recipe.overnightDelta",
    "saropaWorkspace.recipe.projectStats",
    "saropaWorkspace.recipe.pruneVscodeTest",
    "saropaWorkspace.recipe.pubspecOutdated",
    "saropaWorkspace.recipe.releaseReadiness",
    "saropaWorkspace.recipe.runBloatScan",
    "saropaWorkspace.recipe.runSavedHygieneScan",
    "saropaWorkspace.recipe.standupDigest",
    "saropaWorkspace.recipe.suiteDailyReport",
    "saropaWorkspace.recipe.versionCheck",
    "saropaWorkspace.releaseBoard.editorLinks.openDocument",
    "saropaWorkspace.releaseBoard.editorLinks.pick",
    "saropaWorkspace.runPinAuto",
    "saropaWorkspace.runPinOnFile",
    "saropaWorkspace.scheduleRecipe",
  ]);
});

test("every view the manifest declares has a tree, a tree provider or a webview behind it", () => {
  const trees = __treeViews().map((v) => v.viewId);
  const providers = __providerRegistrations().filter((p) => p.kind === "webviewView" || p.kind === "treeData").map((p) => p.id);
  const present = new Set([...trees, ...providers]);
  assert.deepEqual(declaredViews().filter((id) => !present.has(id)), []);
  assert.deepEqual(trees, [
    "saropaWorkspace.pins", "saropaWorkspace.watches", "saropaWorkspace.recipes", "saropaWorkspace.projectFiles",
    "saropaWorkspace.scripts", "saropaWorkspace.notes", "saropaWorkspace.controlCenter",
  ]);
});

test("activation returns the version 1 API, whose board group call hands back something that can be disposed", () => {
  assert.equal(api.apiVersion, 1);
  const handle = api.addBoardGroup({ id: "x", title: "X", load: async () => [] } as never);
  assert.equal(typeof handle.dispose, "function");
  handle.dispose();
});

test("activation loads the shortcut set, creating the project file", () => {
  assert.equal(nodeFs.existsSync(`${fx.dir}/.saropa/saropa-workspace.json`), true);
});

test("status bar items are created for the schedule and the set switcher", () => {
  assert.ok(__statusBarItems().length >= 2);
});

test("a single click opens the shortcut and a double click runs it, looked up by id", async () => {
  fx.write("a.ts", "x");
  await run("addProjectPin", Uri.file(`${fx.dir}/a.ts`));
  await settle();
  const shortcut = (await vscodeStoreShortcuts()).find((s) => s.path === "a.ts")!;
  __resetRecordedCommands();
  await run("activatePin", shortcut);
  mock.timers.tick(400);
  assert.deepEqual(__recordedCommands().map((c) => [c.command, (c.args[0] as { id: string }).id]), [
    ["saropaWorkspace.openPin", shortcut.id],
  ]);
  __resetRecordedCommands();
  await run("activatePin", shortcut);
  mock.timers.tick(100);
  await run("activatePin", shortcut);
  mock.timers.tick(1000);
  assert.deepEqual(__recordedCommands().map((c) => [c.command, (c.args[0] as { id: string }).id]), [
    ["saropaWorkspace.runPin", shortcut.id],
  ]);
});

test("a click on a shortcut that no longer exists does nothing", async () => {
  await run("activatePin", { id: "gone", scope: "project" });
  mock.timers.tick(1000);
  assert.deepEqual(__recordedCommands().filter((c) => c.command.startsWith("saropaWorkspace.")), []);
});

test("removing a shortcut by any route clears its remembered values and captured output", async () => {
  fx.write("a.ts", "x");
  const uri = Uri.file(`${fx.dir}/a.ts`);
  await run("addProjectPin", uri);
  await settle();
  const shortcut = (await vscodeStoreShortcuts()).find((s) => s.path === "a.ts")!;
  await promptMemory.remember(shortcut.id, new Map([["k", "v"]]));
  runOutputs.record(shortcut.id, { output: "out", endedAt: 1, exitCode: 0 });
  assert.equal(promptMemory.has(shortcut.id), true);

  await run("removeProjectPin", uri);
  await settle();
  assert.equal(promptMemory.has(shortcut.id), false);
  assert.equal(runOutputs.latest(shortcut.id), undefined);
});

test("activation alone never counts a use or shows the rating prompt", () => {
  assert.equal(context.globalState.get(RATE_USE_COUNT_KEY), undefined);
  assert.equal(context.globalState.get("saropaWorkspace.ratePrompt.activationCount"), undefined);
  assert.equal(__infoMessages().some((m) => m.startsWith("Finding Saropa Workspace helpful?")), false);
});

test("runs the user starts count toward the rating prompt and an automatic run does not", async () => {
  // Url shortcuts: the run completes once the host reports the URL opened, with no
  // process to wait on. Distinct ids, so the repeat-invocation guard never applies.
  const url = (tag: string): { id: string; scope: string; path: string; action: { kind: string; url: string } } => ({
    id: `rate-${tag}`, scope: "project", path: "", action: { kind: "url", url: `https://rate.test/${tag}` },
  });
  const opened = (tag: string): boolean => __externalOpens().includes(`https://rate.test/${tag}`);

  await run("runPin", url("a"));
  await settleUntil(() => opened("a") && context.globalState.get(RATE_USE_COUNT_KEY) === 1);
  await run("runPinAuto", url("b"));
  await settleUntil(() => opened("b"));
  await run("runPin", url("c"));
  await settleUntil(() => opened("c") && context.globalState.get(RATE_DEFERRED_KEY) === 1);

  // The 2nd counted use (c) prompted; the stub closes the toast, which defers it and
  // resets the count. Had the automatic run counted, b would have prompted instead and
  // c would have left the count at 3.
  const prompt = l10n("ratePrompt.message", {
    storeUrl: "https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace",
    issuesUrl: "https://github.com/saropa/saropa_workspace/issues",
  });
  assert.equal(__infoMessages().filter((m) => m === prompt).length, 1);
  assert.equal(context.globalState.get(RATE_USE_COUNT_KEY), 2);
});

test("deactivating does nothing, and disposing every subscription releases every file watcher", () => {
  assert.equal(deactivate(), undefined);
  assert.ok(__fileWatchers().length > 0);
  for (const s of context.subscriptions) {
    s.dispose();
  }
  assert.deepEqual(__fileWatchers().filter((w) => !w.disposed).map((w) => w.pattern), []);
});

async function vscodeStoreShortcuts(): Promise<Array<{ id: string; path: string; scope: string }>> {
  const file = JSON.parse(nodeFs.readFileSync(`${fx.dir}/.saropa/saropa-workspace.json`, "utf8")) as { pins: Array<{ id: string; path: string; scope: string }> };
  return file.pins;
}
