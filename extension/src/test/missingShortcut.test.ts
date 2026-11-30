// Tests for the moved-file search, driven through the real open entry point and a real
// ShortcutStore over a temp project.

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
  __setPickHandler,
  __resetHandlers,
  __resetWarnings,
  __setWarningAnswer,
  __warningMessages,
  __infoMessages,
  __setInfoAnswer,
  __resetInfo,
  __openedDocuments,
  __resetOpenedDocuments,
} from "./_stub/vscode";
import { fakeContext } from "./_stub/context";
import { ShortcutStore } from "../model/shortcutStore";
import { tappedShortcuts } from "../model/tappedShortcuts";
import { telemetry } from "../exec/telemetry";
import { openShortcut } from "../commands/shortcutOpen";
import type { Shortcut } from "../model/shortcut";

let dir: string;
let store: ShortcutStore;

function write(rel: string): void {
  nodeFs.mkdirSync(nodePath.dirname(`${dir}/${rel}`), { recursive: true });
  nodeFs.writeFileSync(`${dir}/${rel}`, "x");
}

// Pins scripts/cap.py, then moves it to each of the given places.
async function movedShortcut(...to: string[]): Promise<Shortcut> {
  write("scripts/cap.py");
  await store.addShortcut(Uri.file(`${dir}/scripts/cap.py`) as never, "project");
  nodeFs.rmSync(`${dir}/scripts/cap.py`);
  to.forEach(write);
  return store.getProjectShortcuts().find((p) => p.path === "scripts/cap.py")!;
}

beforeEach(async () => {
  __resetConfig();
  __setConfig("saropaWorkspace", "recipes.enabled", false);
  dir = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "sw-moved-")).replace(/\\/g, "/");
  __setWorkspaceFolders([{ uri: Uri.file(dir), name: "proj", index: 0 }]);
  __resetWarnings();
  __resetInfo();
  __resetHandlers();
  __resetOpenedDocuments();
  const ctx = fakeContext();
  tappedShortcuts.init(ctx as never);
  telemetry.init(ctx);
  store = new ShortcutStore(ctx);
  await store.init();
  // Choose Search Project on the recovery prompt; every other warning is dismissed.
  __setWarningAnswer((m, items) => (m.startsWith("Can't open") ? items[0] : undefined));
});

afterEach(() => {
  __setWorkspaceFolders(undefined);
  __resetConfig();
  __resetWarnings();
  __resetInfo();
  __resetHandlers();
  __resetOpenedDocuments();
  nodeFs.rmSync(dir, { recursive: true, force: true });
});

test("a single match is confirmed, saved folder-relative and reopened on Try Again", async () => {
  const pin = await movedShortcut("scripts/media/cap.py", "node_modules/p/cap.py");
  __setInfoAnswer((_m, buttons) => buttons[0]);
  await openShortcut(store, pin);
  assert.equal(store.findShortcut(pin.id)!.path, "scripts/media/cap.py");
  assert.deepEqual(__infoMessages(), [
    "Found scripts/media/cap.py. Save it as the new path for cap.py?",
    "Re-pointed cap.py to scripts/media/cap.py.",
  ]);
  assert.deepEqual(__openedDocuments(), [`${dir}/scripts/media/cap.py`]);
});

test("declining a single match keeps the path and says so", async () => {
  const pin = await movedShortcut("scripts/media/cap.py");
  await openShortcut(store, pin);
  assert.equal(store.findShortcut(pin.id)!.path, "scripts/cap.py");
  assert.equal(__infoMessages().at(-1), "cap.py was not changed. It still points at scripts/cap.py.");
});

test("several matches are listed nearest first and the picked one is saved", async () => {
  const pin = await movedShortcut("other/deep/cap.py", "scripts/media/cap.py");
  let labels: string[] = [];
  __setPickHandler(async (items) => {
    labels = (items as Array<{ label: string }>).map((i) => i.label);
    return items[1];
  });
  await openShortcut(store, pin);
  assert.deepEqual(labels, ["scripts/media/cap.py", "other/deep/cap.py"]);
  assert.equal(store.findShortcut(pin.id)!.path, "other/deep/cap.py");
});

test("canceling the pick keeps the path and says so", async () => {
  const pin = await movedShortcut("a/cap.py", "b/cap.py");
  await openShortcut(store, pin);
  assert.equal(store.findShortcut(pin.id)!.path, "scripts/cap.py");
  assert.equal(__infoMessages().at(-1), "cap.py was not changed. It still points at scripts/cap.py.");
});

test("no match names the file", async () => {
  const pin = await movedShortcut();
  await openShortcut(store, pin);
  assert.equal(__warningMessages().at(-1), "No file named cap.py was found for cap.py.");
});
