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
  __setOpenDialogHandler,
  __infoCalls,
  window,
  workspace,
} from "./_stub/vscode";
import { fakeContext } from "./_stub/context";
import { ShortcutStore } from "../model/shortcutStore";
import { tappedShortcuts } from "../model/tappedShortcuts";
import { telemetry } from "../exec/telemetry";
import { openShortcut } from "../commands/shortcutOpen";
import { runShortcutCommand } from "../commands/shortcutExecution";
import { handleMissingFile } from "../commands/missingShortcut";
import { repairSharedIds } from "../commands/sharedIdRepair";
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

// Replaces one member of a stub namespace for a single call, restoring it afterwards.
async function swapped(owner: object, key: string, fake: unknown, act: () => Promise<void>): Promise<void> {
  const bag = owner as Record<string, unknown>;
  const real = bag[key];
  bag[key] = fake;
  try {
    await act();
  } finally {
    bag[key] = real;
  }
}

test("Try Again repeats the action on the one-off copy, with only the path replaced", async () => {
  const pin = await movedShortcut("scripts/media/cap.py");
  const exec = { args: ["--once"], cwd: "tmp", env: { A: "1" } };
  __setInfoAnswer((_m, buttons) => buttons[0]);
  let retried: Shortcut | undefined;
  await handleMissingFile(store, { ...pin, exec }, {
    uri: store.resolveUri(pin) as never,
    retry: async (s) => void (retried = s),
  });
  assert.equal(retried?.path, "scripts/media/cap.py");
  assert.deepEqual(retried?.exec, exec);
  assert.equal(store.findShortcut(pin.id)!.exec, undefined, "the one-off values are not stored");
});

test("Try Again after a run is not dropped as a stray double trigger", async () => {
  write("a/notes.zzz");
  await store.addShortcut(Uri.file(`${dir}/a/notes.zzz`) as never, "project");
  nodeFs.renameSync(`${dir}/a`, `${dir}/b`);
  __setInfoAnswer((_m, buttons) => buttons[0]);
  await runShortcutCommand(store, store.getProjectShortcuts().find((p) => p.path === "a/notes.zzz")!);
  // A file with no interpreter is opened by a run, which shows the retry went through.
  assert.deepEqual(__openedDocuments(), [`${dir}/b/notes.zzz`]);
});

test("a remote global shortcut searches for the decoded file name", async () => {
  write("sub/my file.py");
  await store.addShortcut(Uri.parse("vscode-remote://host/old/my%20file.py") as never, "global");
  __setInfoAnswer((_m, buttons) => buttons[0]);
  await openShortcut(store, store.getGlobalShortcuts()[0]);
  assert.equal(store.getGlobalShortcuts()[0].path, `${dir}/sub/my file.py`);
});

test("a file kept in a build folder is found there again", async () => {
  write("build/a/gen.py");
  await store.addShortcut(Uri.file(`${dir}/build/a/gen.py`) as never, "project");
  nodeFs.renameSync(`${dir}/build/a`, `${dir}/build/b`);
  __setInfoAnswer((_m, buttons) => buttons[0]);
  const pin = store.getProjectShortcuts().find((p) => p.path === "build/a/gen.py")!;
  await openShortcut(store, pin);
  assert.equal(store.findShortcut(pin.id)!.path, "build/b/gen.py");
});

test("a nested workspace folder's files are not offered to the outer project shortcut", async () => {
  const pin = await movedShortcut("scripts/media/cap.py", "inner/cap.py");
  __setWorkspaceFolders([
    { uri: Uri.file(dir), name: "proj", index: 0 },
    { uri: Uri.file(`${dir}/inner`), name: "inner", index: 1 },
  ]);
  __setInfoAnswer((_m, buttons) => buttons[0]);
  await openShortcut(store, pin);
  assert.equal(__infoMessages()[0], "Found scripts/media/cap.py. Save it as the new path for cap.py?");
});

test("reaching the search limit is reported", async () => {
  const pin = await movedShortcut();
  const many = Array.from({ length: 5000 }, (_v, i) => Uri.file(`${dir}/d${i}/cap.py`));
  await swapped(workspace, "findFiles", async () => many, () => openShortcut(store, pin));
  assert.ok(__warningMessages().includes("The search for cap.py stopped at 5000 files, so some may not be listed."));
});

test("canceling the search offers nothing and says the shortcut was not changed", async () => {
  const pin = await movedShortcut("scripts/media/cap.py");
  const canceled = async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>): Promise<unknown> =>
    task({}, { isCancellationRequested: true });
  await swapped(window, "withProgress", canceled, () => openShortcut(store, pin));
  assert.deepEqual(__infoMessages(), ["cap.py was not changed. It still points at scripts/cap.py."]);
  assert.equal(store.findShortcut(pin.id)!.path, "scripts/cap.py");
});

test("a shortcut removed while the prompt was open is reported as gone, not as outside the folder", async () => {
  const pin = await movedShortcut("scripts/media/cap.py");
  __setWarningAnswer((m, items) => (m.startsWith("Can't open") ? items[1] : undefined));
  __setOpenDialogHandler(async () => {
    await store.removeShortcut(pin);
    return [Uri.file(`${dir}/scripts/media/cap.py`)];
  });
  await openShortcut(store, pin);
  assert.equal(__warningMessages().at(-1), "cap.py is no longer in the shortcut list, so the new path was not saved.");
});

test("an auto shortcut is offered neither Search Project nor Relocate", async () => {
  const pin = { ...(await movedShortcut()), isAuto: true };
  let offered: string[] = [];
  __setWarningAnswer((_m, items) => ((offered = items), undefined));
  await handleMissingFile(store, pin, { uri: store.resolveUri(pin) as never });
  assert.deepEqual(offered, ["Remove", "Show in Folder"]);
});

test("dismissing the no-match warning says the shortcut was not changed", async () => {
  const pin = await movedShortcut();
  await openShortcut(store, pin);
  assert.deepEqual(__infoMessages(), ["cap.py was not changed. It still points at scripts/cap.py."]);
});

test("a very large match list is cut, says so, and still offers picking by hand", async () => {
  const pin = await movedShortcut();
  const many = Array.from({ length: 250 }, (_v, i) => Uri.file(`${dir}/d${i}/cap.py`));
  let rows: Array<{ label: string; uri?: unknown }> = [];
  let placeHolder = "";
  __setPickHandler(async (items, options) => {
    rows = items as typeof rows;
    placeHolder = (options as { placeHolder: string }).placeHolder;
    return undefined;
  });
  await swapped(workspace, "findFiles", async () => many, () => openShortcut(store, pin));
  assert.equal(rows.length, 201);
  assert.equal(rows.at(-1)!.label, "Relocate...");
  assert.equal(rows.at(-1)!.uri, undefined);
  assert.equal(placeHolder, "Showing the 200 closest of 250 files. Old path: scripts/cap.py");
});

test("a search that rejects after a cancel reports no change and no error", async () => {
  const pin = await movedShortcut("scripts/media/cap.py");
  const token = { isCancellationRequested: false };
  const progress = async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>): Promise<unknown> =>
    task({}, token);
  const rejecting = async (): Promise<never> => {
    token.isCancellationRequested = true;
    throw new Error("Canceled");
  };
  await swapped(window, "withProgress", progress, () =>
    swapped(workspace, "findFiles", rejecting, () => openShortcut(store, pin))
  );
  assert.deepEqual(__infoMessages(), ["cap.py was not changed. It still points at scripts/cap.py."]);
});

test("the saved path comes from the URI path, not from fsPath", async () => {
  const pin = await movedShortcut();
  const folder = { uri: Uri.file(dir), name: "proj", index: 0 };
  // A provider-backed file: only its URI path describes where it is.
  const virtual = {
    scheme: "file",
    authority: "",
    path: `${Uri.file(dir).path}/virtual/cap.py`,
    fsPath: "unrelated-os-path",
    toString: () => "virtual-cap",
  };
  // Only the save is accepted: Try Again would look for a file that is not on disk.
  __setInfoAnswer((_m, buttons) => buttons.find((b) => b === "Save Path"));
  await swapped(workspace, "getWorkspaceFolder", () => folder, () =>
    swapped(workspace, "findFiles", async () => [virtual], () => openShortcut(store, pin))
  );
  assert.equal(store.findShortcut(pin.id)!.path, "virtual/cap.py");
});

// Pins several files under scripts/, then moves all of them to scripts/media.
async function movedFolder(...names: string[]): Promise<Shortcut[]> {
  for (const name of names) {
    write(`scripts/${name}`);
    await store.addShortcut(Uri.file(`${dir}/scripts/${name}`) as never, "project");
  }
  nodeFs.renameSync(`${dir}/scripts`, `${dir}/moved`);
  nodeFs.mkdirSync(`${dir}/scripts`);
  nodeFs.renameSync(`${dir}/moved`, `${dir}/scripts/media`);
  return names.map((n) => store.getProjectShortcuts().find((p) => p.path === `scripts/${n}`)!);
}

const pathOf = (pin: Shortcut): string => store.findShortcut(pin.id)!.path;

// Saves the found path, and answers any later toast carrying one of the given buttons.
function answering(...labels: string[]): void {
  __setInfoAnswer((_m, buttons) => buttons.find((b) => b === "Save Path" || labels.includes(b)));
}

test("files moved the same way are offered once and updated on confirm", async () => {
  const [cap, a, b] = await movedFolder("cap.py", "a.py", "b.py");
  answering("Update Paths");
  await openShortcut(store, cap);
  assert.equal(pathOf(a), "scripts/media/a.py");
  assert.equal(pathOf(b), "scripts/media/b.py");
  // The Try Again toast comes before the second offer.
  assert.deepEqual(__infoMessages().slice(1), [
    "Re-pointed cap.py to scripts/media/cap.py.",
    "Missing files from the same folder as cap.py: 2. Update their paths? a.py → scripts/media/a.py; b.py → scripts/media/b.py",
    "Re-pointed: a.py, b.py.",
  ]);
  assert.deepEqual(__infoCalls().at(-1)!.buttons, ["Undo"]);
});

test("Try Again still works when the second offer is dismissed", async () => {
  const [cap, a] = await movedFolder("cap.py", "a.py", "b.py");
  answering("Try Again");
  await openShortcut(store, cap);
  assert.deepEqual(__openedDocuments(), [`${dir}/scripts/media/cap.py`]);
  assert.equal(pathOf(a), "scripts/a.py");
  assert.ok(__infoMessages().includes("Not changed: a.py, b.py."));
});

test("Undo puts the old paths back", async () => {
  const [cap, a, b] = await movedFolder("cap.py", "a.py", "b.py");
  answering("Update Paths", "Undo");
  await openShortcut(store, cap);
  assert.equal(pathOf(a), "scripts/a.py");
  assert.equal(pathOf(b), "scripts/b.py");
  assert.equal(pathOf(cap), "scripts/media/cap.py", "the first re-point stays");
  assert.equal(__infoMessages().at(-1), "Restored the old paths: a.py, b.py.");
});

test("a failed save is reported beside what was saved", async () => {
  const [cap, a, b] = await movedFolder("cap.py", "a.py", "b.py");
  answering("Update Paths");
  const real = store.updateShortcutPath.bind(store);
  const failing = async (s: Shortcut, u: never): Promise<boolean> => {
    if (s.id === b.id) {
      throw new Error("disk full");
    }
    return real(s, u);
  };
  await swapped(store, "updateShortcutPath", failing, () => openShortcut(store, cap));
  assert.equal(pathOf(a), "scripts/media/a.py");
  assert.equal(pathOf(b), "scripts/b.py");
  assert.equal(__warningMessages().at(-1), "Re-pointed: a.py. Not saved: b.py: disk full.");
});

test("a shortcut whose file did not follow is not offered", async () => {
  const [cap, a] = await movedFolder("cap.py", "a.py");
  nodeFs.rmSync(`${dir}/scripts/media/a.py`);
  answering("Update Paths");
  await openShortcut(store, cap);
  assert.equal(pathOf(a), "scripts/a.py");
  assert.equal(__infoMessages().length, 2);
});

test("a global path outside the searched folder lifts no exclusion", async () => {
  write("build/gen/cap.py");
  write("src/cap.py");
  await store.addShortcut(Uri.file("/elsewhere/build/cap.py") as never, "global");
  __setInfoAnswer((_m, buttons) => buttons.find((b) => b === "Save Path"));
  await openShortcut(store, store.getGlobalShortcuts()[0]);
  // One hit only, so it is confirmed directly: the copy under build/ stays excluded.
  assert.equal(store.getGlobalShortcuts()[0].path, `${dir}/src/cap.py`);
});

test("Try Again keeps settings edited while the prompt was open, under the one-off values", async () => {
  const pin = await movedShortcut("scripts/media/cap.py");
  __setWarningAnswer((m, items) => (m.startsWith("Can't open") ? items[1] : undefined));
  __setOpenDialogHandler(async () => {
    await store.updateShortcutExec(store.findShortcut(pin.id)!, { command: "py", cwd: "new" });
    return [Uri.file(`${dir}/scripts/media/cap.py`)];
  });
  __setInfoAnswer((_m, buttons) => buttons[0]);
  let retried: Shortcut | undefined;
  await handleMissingFile(store, { ...pin, exec: { args: ["--once"] } }, {
    uri: store.resolveUri(pin) as never,
    retry: async (s) => void (retried = s),
  });
  assert.deepEqual({ ...retried!.exec }, { command: "py", cwd: "new", args: ["--once"] });
});

test("Try Again on a shortcut removed meanwhile says the action was not repeated", async () => {
  const pin = await movedShortcut("scripts/media/cap.py");
  const answer = async (message: string, ...buttons: string[]): Promise<string | undefined> => {
    if (message.startsWith("Re-pointed")) {
      await store.removeShortcut(store.findShortcut(pin.id)!);
    }
    return buttons[0];
  };
  await swapped(window, "showInformationMessage", answer, () => openShortcut(store, pin));
  assert.equal(__warningMessages().at(-1), "cap.py is no longer in the shortcut list, so the action was not repeated.");
  assert.deepEqual(__openedDocuments(), []);
});

test("a shortcut whose file came back while the offer waited is skipped and named", async () => {
  const [cap, a, b] = await movedFolder("cap.py", "a.py", "b.py");
  __setInfoAnswer((_m, buttons) => {
    if (buttons.includes("Update Paths")) {
      write("scripts/a.py");
    }
    return buttons.find((label) => label === "Save Path" || label === "Update Paths");
  });
  await openShortcut(store, cap);
  assert.equal(pathOf(a), "scripts/a.py");
  assert.equal(pathOf(b), "scripts/media/b.py");
  assert.equal(__warningMessages().at(-1), "Re-pointed: b.py. Not saved: a.py: its file is back at the old path.");
});

test("Undo restores the exact string that was stored", async () => {
  const [cap, a] = await movedFolder("cap.py", "a.py");
  await store.restoreShortcutPath(a, "./scripts/a.py");
  answering("Update Paths", "Undo");
  await openShortcut(store, cap);
  assert.equal(pathOf(a), "./scripts/a.py");
});

test("a save that throws after writing counts as saved and can be undone", async () => {
  const [cap, a] = await movedFolder("cap.py", "a.py");
  answering("Update Paths", "Undo");
  const real = store.updateShortcutPath.bind(store);
  const failing = async (s: Shortcut, u: never): Promise<boolean> => {
    const written = await real(s, u);
    if (s.id === a.id) {
      throw new Error("refresh failed");
    }
    return written;
  };
  await swapped(store, "updateShortcutPath", failing, () => openShortcut(store, cap));
  assert.ok(__infoMessages().includes("Re-pointed: a.py."));
  assert.equal(pathOf(a), "scripts/a.py");
  assert.equal(__infoMessages().at(-1), "Restored the old paths: a.py.");
});

test("a stat error other than not-found does not offer re-pointing", async () => {
  const [cap, a] = await movedFolder("cap.py", "a.py");
  answering("Update Paths");
  const real = workspace.fs.stat.bind(workspace.fs);
  const denied = async (uri: Parameters<typeof real>[0]): ReturnType<typeof real> => {
    if (uri.path.endsWith("/scripts/a.py")) {
      throw Object.assign(new Error("denied"), { code: "NoPermissions" });
    }
    return real(uri);
  };
  await swapped(workspace.fs, "stat", denied, () => openShortcut(store, cap));
  assert.equal(pathOf(a), "scripts/a.py");
  assert.equal(__infoMessages().length, 2);
});

test("Try Again is refused when the id became shared while the offer waited", async () => {
  const pin = await movedShortcut("scripts/media/cap.py");
  const config = `${dir}/.saropa/saropa-workspace.json`;
  const answer = async (message: string, ...buttons: string[]): Promise<string | undefined> => {
    if (message.startsWith("Re-pointed")) {
      // A hand-copied entry appears before the click.
      const doc = JSON.parse(nodeFs.readFileSync(config, "utf8"));
      doc.pins.push({ ...doc.pins[0], order: 9 });
      nodeFs.writeFileSync(config, JSON.stringify(doc));
      await store.refresh();
    }
    return buttons[0];
  };
  await swapped(window, "showInformationMessage", answer, () => openShortcut(store, pin));
  assert.match(__warningMessages().at(-1)!, /^cap\.py shares its id/);
  assert.deepEqual([...__openedDocuments()], []);
});

// Re-points a moved file, adds a hand-copied entry before Try Again is clicked, repairs the
// ids and then clicks.
async function retryAfterRepair(copy: Record<string, unknown>): Promise<Shortcut> {
  const pin = await movedShortcut("scripts/media/cap.py");
  const config = `${dir}/.saropa/saropa-workspace.json`;
  const answer = async (message: string, ...buttons: string[]): Promise<string | undefined> => {
    if (message.startsWith("Re-pointed")) {
      const doc = JSON.parse(nodeFs.readFileSync(config, "utf8"));
      doc.pins.push({ ...doc.pins[0], ...copy });
      nodeFs.writeFileSync(config, JSON.stringify(doc));
      await store.refresh();
      await repairSharedIds(store);
      return buttons[0];
    }
    return message.startsWith("Found") ? buttons[0] : undefined;
  };
  await swapped(window, "showInformationMessage", answer, () => openShortcut(store, pin));
  return pin;
}

test("Try Again after a repair runs the shortcut acted on, not the copy that kept the id", async () => {
  write("other.py");
  // The copy sorts first, so it takes the id when the repair runs.
  const pin = await retryAfterRepair({ path: "other.py", order: -1 });
  assert.equal(store.findShortcut(pin.id)!.path, "other.py");
  assert.deepEqual([...__openedDocuments()], [`${dir}/scripts/media/cap.py`]);
});

test("Try Again is refused when a repair leaves two shortcuts with the same folder and path", async () => {
  await retryAfterRepair({ order: 9 });
  assert.match(__warningMessages().at(-1)!, /^cap\.py could not be matched/);
  assert.deepEqual([...__openedDocuments()], []);
});
