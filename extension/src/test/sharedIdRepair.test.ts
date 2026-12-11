// Tests for shared-id detection and repair, and for the missing / unreachable split, driven
// through the real entry points and a real ShortcutStore over a temp project.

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
  __setWarningAnswer,
  __warningMessages,
  __resetInfo,
  __setInfoAnswer,
  __infoMessages,
  workspace,
  window,
} from "./_stub/vscode";
import { fakeContext } from "./_stub/context";
import { ShortcutStore } from "../model/shortcutStore";
import { repairSharedIds, watchSharedIds, refuseSharedId } from "../commands/sharedIdRepair";
import { existingFileUri, handleMissingFile, unattendedFile } from "../commands/missingShortcut";
import { removeShortcutForUri } from "../commands/shortcutAddRemove";
import { diskState } from "../utils/diskState";
import { getOutputChannel } from "../exec/terminalRunner";

let dir: string;
let store: ShortcutStore;
const configPath = (): string => `${dir}/.saropa/saropa-workspace.json`;
// Only the parts of the saved file that these tests read.
interface SavedPin {
  id: string;
  custom?: number;
  triggers: Array<{ pinId: string }>;
  exec: { dependsOn: string };
}
interface SavedDoc {
  extra: unknown;
  pins: SavedPin[];
  sets: Array<{ note?: string; pins: SavedPin[] }>;
}
const read = (): SavedDoc => JSON.parse(nodeFs.readFileSync(configPath(), "utf8"));

// A hand-edited file: two shortcuts with one id, a trigger on it, and unknown fields.
const DOC = {
  version: 3,
  extra: { keep: true },
  pins: [
    { id: "dup", path: "a.sh", order: 0, custom: 1 },
    { id: "dup", path: "b.sh", order: 1 },
    { id: "c", path: "c.sh", order: 2, triggers: [{ kind: "pin", pinId: "dup" }] },
  ],
  sets: [
    {
      name: "Other",
      note: "keep",
      pins: [
        { id: "dup", path: "d.sh", order: 0 },
        { id: "e", path: "e.sh", order: 1, exec: { dependsOn: "dup" } },
      ],
      groups: [],
    },
  ],
};

// Waits on the result itself rather than a number of event-loop turns.
async function until(done: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!done() && Date.now() < end) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(done(), "timed out");
}

beforeEach(async () => {
  __resetConfig();
  __setConfig("saropaWorkspace", "recipes.enabled", false);
  dir = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "sw-shared-")).replace(/\\/g, "/");
  __setWorkspaceFolders([{ uri: Uri.file(dir), name: "proj", index: 0 }]);
  __resetWarnings();
  __resetInfo();
  nodeFs.mkdirSync(`${dir}/.saropa`);
  nodeFs.writeFileSync(configPath(), JSON.stringify(DOC, null, 4));
  store = new ShortcutStore(fakeContext());
  await store.init();
});

afterEach(() => {
  __setWorkspaceFolders(undefined);
  __resetConfig();
  __resetWarnings();
  __resetInfo();
  nodeFs.rmSync(dir, { recursive: true, force: true });
});

test("shared ids are announced once and dismissing changes nothing", async () => {
  const before = nodeFs.readFileSync(configPath(), "utf8");
  const watch = watchSharedIds(store);
  try {
    await until(() => __warningMessages().length === 1);
    await store.refresh();
    await store.refresh();
    assert.equal(__warningMessages().length, 1);
    assert.match(__warningMessages()[0], /a\.sh in proj, b\.sh in proj, d\.sh in proj, set Other/);
    assert.equal(nodeFs.readFileSync(configPath(), "utf8"), before);
  } finally {
    watch.dispose();
  }
});

test("repair keeps the looked-up id, keeps unknown fields and follows references per list", async () => {
  await repairSharedIds(store);
  const doc = read();
  assert.equal(doc.pins[0].id, "dup");
  assert.notEqual(doc.pins[1].id, "dup");
  assert.equal(doc.pins[2].triggers[0].pinId, "dup", "the keeper's list stays on the keeper");
  const [copy, dependent] = doc.sets[0].pins;
  assert.notEqual(copy.id, "dup");
  assert.equal(dependent.exec.dependsOn, copy.id, "the copy's own list follows the copy");
  assert.deepEqual([doc.extra, doc.pins[0].custom, doc.sets[0].note], [{ keep: true }, 1, "keep"]);
  assert.equal(store.isSharedId("dup"), false);
});

test("Undo restores the old ids", async () => {
  __setInfoAnswer((_m, buttons) => (buttons.includes("Undo") ? "Undo" : undefined));
  // Undo is offered again only on failure, so one answer ends the run.
  await repairSharedIds(store);
  assert.deepEqual(read(), DOC);
});

test("a shared id refuses a write by id", () => {
  const pin = store.findShortcut("dup")!;
  assert.equal(refuseSharedId(store, pin), true);
  assert.equal(refuseSharedId(store, store.findShortcut("c")!), false);
});

test("a stat error other than not-found is reported with its reason, with no choices", async () => {
  const fsApi = workspace.fs as unknown as { stat: (uri: unknown) => Promise<unknown> };
  const real = fsApi.stat;
  fsApi.stat = async () => {
    throw Object.assign(new Error("permission denied"), { code: "NoPermissions" });
  };
  let offered: string[] = [];
  __setWarningAnswer((_m, items) => void (offered = [...items]));
  try {
    const uri = await existingFileUri(store, store.findShortcut("c")!, async () => undefined);
    assert.equal(uri, undefined);
    assert.equal(__warningMessages().at(-1), "Can't reach the file for c.sh at c.sh: permission denied");
    assert.deepEqual(offered, []);
  } finally {
    fsApi.stat = real;
  }
});

test("an unattended check returns without waiting for the missing-file prompt", async () => {
  const result = await unattendedFile(store, store.findShortcut("c")!, async () => undefined);
  assert.equal(result.kind, "missing");
  assert.match(__warningMessages().at(-1)!, /^Can't open c\.sh/);
});

// Runs `body` with one file system method replaced, restoring it afterwards.
async function withFs(name: "stat" | "readFile", fake: (uri: unknown) => Promise<unknown>, body: () => Promise<void>): Promise<void> {
  const fsApi = workspace.fs as unknown as Record<string, (uri: unknown) => Promise<unknown>>;
  const real = fsApi[name];
  fsApi[name] = fake;
  try {
    await body();
  } finally {
    fsApi[name] = real;
  }
}

const failWith = (code: string, message: string) => async (): Promise<never> => {
  throw Object.assign(new Error(message), { code });
};

test("auto shortcuts repeated by same-named folders do not count as a shared id", async () => {
  const other = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "sw-twin-")).replace(/\\/g, "/");
  try {
    for (const root of [dir, other]) {
      nodeFs.writeFileSync(`${root}/README.md`, "x");
    }
    __setConfig("saropaWorkspace", "autoPins.patterns", ["README.md"]);
    __setWorkspaceFolders([
      { uri: Uri.file(dir), name: "proj", index: 0 },
      { uri: Uri.file(other), name: "proj", index: 1 },
    ]);
    await store.rescan();
    const twins = store.getProjectShortcuts().filter((p) => p.id === "auto:proj:README.md");
    assert.equal(twins.length, 2);
    assert.equal(store.isSharedId(twins[0].id), false);
    assert.equal(refuseSharedId(store, twins[0]), false);
  } finally {
    nodeFs.rmSync(other, { recursive: true, force: true });
  }
});

test("a path that runs through a file counts as missing", async () => {
  await withFs("stat", failWith("FileNotADirectory", "not a directory"), async () => {
    assert.equal((await diskState(Uri.file(`${dir}/a/b`) as never)).kind, "missing");
  });
});

test("removing a file's shortcut is refused while its id is shared", async () => {
  const before = nodeFs.readFileSync(configPath(), "utf8");
  await removeShortcutForUri(store, Uri.file(`${dir}/a.sh`) as never, "project");
  assert.equal(nodeFs.readFileSync(configPath(), "utf8"), before);
  assert.match(__warningMessages().at(-1)!, /^a\.sh shares its id/);
});

test("an old missing-file notification does not remove a shortcut whose file came back", async () => {
  const pin = store.findShortcut("c")!;
  __setWarningAnswer((_m, items) => {
    nodeFs.writeFileSync(`${dir}/c.sh`, "x");
    return items.find((i) => i === "Remove");
  });
  await handleMissingFile(store, pin, { uri: store.resolveUri(pin) as never });
  assert.ok(store.findShortcut("c"));
  assert.equal(__infoMessages().at(-1), "The file for c.sh is there again at c.sh, so nothing was changed.");
});

test("an old missing-file notification does not act on a shortcut re-pointed since", async () => {
  const pin = { ...store.findShortcut("c")!, path: "older.sh" };
  __setWarningAnswer((_m, items) => items.find((i) => i === "Remove"));
  await handleMissingFile(store, pin, { uri: Uri.file(`${dir}/older.sh`) as never });
  assert.ok(store.findShortcut("c"));
  assert.match(__warningMessages().at(-1)!, /was changed while this was waiting/);
});

test("an unresolvable path raises one warning while the first is still open", async () => {
  const orphan = { id: "orphan", path: "x.sh", scope: "project", order: 0 } as never;
  const api = window as unknown as { showWarningMessage: (m: string) => Promise<undefined> };
  const real = api.showWarningMessage;
  const shown: string[] = [];
  let close = (): void => undefined;
  api.showWarningMessage = (m: string) => {
    shown.push(m);
    return new Promise((resolve) => (close = () => resolve(undefined)));
  };
  try {
    await unattendedFile(store, orphan, async () => undefined);
    await unattendedFile(store, orphan, async () => undefined);
    assert.equal(shown.length, 1);
  } finally {
    close();
    api.showWarningMessage = real;
  }
});

test("an unreadable shortcuts file is logged once until it reads again", async () => {
  const lines = (getOutputChannel() as unknown as { lines: string[] }).lines;
  const count = (): number => lines.filter((l) => l.includes("locked by another program")).length;
  await withFs("readFile", failWith("NoPermissions", "locked by another program"), async () => {
    await repairSharedIds(store);
    await repairSharedIds(store);
    assert.equal(count(), 1);
  });
  // A good read forgets the error, so the next failure is logged again.
  await repairSharedIds(store);
  await withFs("readFile", failWith("NoPermissions", "locked by another program"), async () => {
    await repairSharedIds(store);
    assert.equal(count(), 2);
  });
});

test("Undo with an unreadable file reports it as not restored and offers Undo again", async () => {
  let offers = 0;
  __setInfoAnswer((_m, buttons) => {
    if (!buttons.includes("Undo")) {
      return undefined;
    }
    nodeFs.writeFileSync(configPath(), "{ broken");
    return "Undo";
  });
  __setWarningAnswer((_m, items) => void (offers += items.includes("Undo") ? 1 : 0));
  await repairSharedIds(store);
  assert.match(__warningMessages().at(-1)!, /^Not restored: proj: /);
  assert.equal(offers, 1);
});
