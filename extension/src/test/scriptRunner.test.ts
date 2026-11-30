// Tests for the library-script run pipeline: the tool-requirement pre-flight
// (missingRequirements) and runLibraryScript's blocking behavior when a required
// tool is absent from PATH. findOnPath does a real filesystem/PATH scan, so these
// tests rely on a command name that is certain to exist on the host (node itself,
// resolved via process.execPath's directory prepended to PATH) and one that is
// certain not to.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import {
  __setWorkspaceFolders,
  __setOpenDialogHandler,
  __resetHandlers,
  __errorMessages,
  __resetErrorMessages,
  __terminals,
  __resetShell,
  Uri,
} from "./_stub/vscode";
import { fakeContext } from "./_stub/context";
import { promptMemory } from "../exec/promptMemory";
import { runLibraryScript, missingRequirements, buildScriptShortcut, PROJECT_FILE_ENV } from "../exec/scriptRunner";
import { setUseListener } from "../exec/runUse";
import { LibraryScript } from "../model/scriptLibrary";

// A command guaranteed to resolve: this test process's own node executable,
// found by prepending its directory to PATH for the duration of each test.
const REAL_COMMAND = path.basename(process.execPath, path.extname(process.execPath));
const FAKE_COMMAND = "definitely-not-a-real-command-xyz";

const originalPath = process.env.PATH ?? process.env.Path;

beforeEach(() => {
  process.env.PATH = `${path.dirname(process.execPath)}${path.delimiter}${originalPath ?? ""}`;
  __resetErrorMessages();
  __setWorkspaceFolders(undefined);
  __resetHandlers();
  // Fresh context each test => empty remembered-token memory, so the low-friction
  // rerun behavior below is not polluted by an earlier test's remembered value.
  promptMemory.init(fakeContext());
});

afterEach(() => {
  process.env.PATH = originalPath;
  __resetErrorMessages();
  __setWorkspaceFolders(undefined);
  __resetHandlers();
});

function scriptWithRequirements(
  requires: LibraryScript["requires"]
): LibraryScript {
  return {
    id: "test-script",
    label: "Test script",
    description: "",
    icon: "file",
    tags: [],
    entry: "test-script/__main__.py",
    requires,
    config: { command: "python" },
  };
}

test("missingRequirements returns a required tool absent from PATH", () => {
  const script = scriptWithRequirements([
    { type: "command", name: FAKE_COMMAND, reason: "does the thing" },
  ]);
  const missing = missingRequirements(script);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].name, FAKE_COMMAND);
});

test("missingRequirements omits a tool that resolves on PATH", () => {
  const script = scriptWithRequirements([
    { type: "command", name: REAL_COMMAND, reason: "runs the runtime" },
  ]);
  assert.deepEqual(missingRequirements(script), []);
});

test("missingRequirements does not block on a missing OPTIONAL tool", () => {
  const script = scriptWithRequirements([
    { type: "command", name: FAKE_COMMAND, reason: "nice to have", optional: true },
  ]);
  assert.deepEqual(missingRequirements(script), []);
});

test("runLibraryScript shows a named diagnostic and does not run when a required tool is missing", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sr-"));
  try {
    const entryDir = path.join(tmp, "scripts", "library", "test-script");
    fs.mkdirSync(entryDir, { recursive: true });
    fs.writeFileSync(path.join(entryDir, "__main__.py"), "", "utf-8");
    __setWorkspaceFolders([
      { uri: Uri.file(tmp), name: "test", index: 0 },
    ]);

    const script = scriptWithRequirements([
      { type: "command", name: FAKE_COMMAND, reason: "does the thing" },
    ]);
    await runLibraryScript(script, tmp);

    const messages = __errorMessages();
    assert.equal(messages.length, 1);
    assert.match(messages[0], new RegExp(FAKE_COMMAND));
    assert.match(messages[0], /Test script/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("runLibraryScript prompts once for an interactive token, then reuses the remembered value on rerun without re-prompting", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sr-"));
  try {
    const entryDir = path.join(tmp, "scripts", "library", "test-script");
    fs.mkdirSync(entryDir, { recursive: true });
    fs.writeFileSync(path.join(entryDir, "__main__.py"), "", "utf-8");
    __setWorkspaceFolders([{ uri: Uri.file(tmp), name: "test", index: 0 }]);

    let dialogCalls = 0;
    __setOpenDialogHandler(async () => {
      dialogCalls++;
      return [Uri.file(path.join(tmp, "logs"))];
    });

    const script: LibraryScript = {
      id: "test-script",
      label: "Test script",
      description: "",
      icon: "file",
      tags: [],
      entry: "test-script/__main__.py",
      requires: [],
      config: { command: REAL_COMMAND, args: ["${pickFolder:Folder}"] },
    };

    // First run: no memory yet, so the folder-browse dialog opens once.
    await runLibraryScript(script, tmp);
    assert.equal(dialogCalls, 1);

    // Second run: the folder was already "set up" — reused silently, no dialog.
    await runLibraryScript(script, tmp);
    assert.equal(dialogCalls, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildScriptShortcut synthesizes the same id/exec shape runLibraryScript runs, so promptMemory keys match", () => {
  const script: LibraryScript = {
    id: "organize-output",
    label: "Organize output folder",
    description: "",
    icon: "file-directory",
    tags: [],
    entry: "organize-output/__main__.py",
    requires: [],
    config: {
      command: "python",
      cwd: "$workspaceRoot",
      args: ["${pickFolder:Folder to organize}"],
      runLocation: "terminal",
    },
  };
  const shortcut = buildScriptShortcut(script, "/ext");
  assert.equal(shortcut.id, "library:organize-output");
  assert.equal(shortcut.label, "Organize output folder");
  assert.equal(shortcut.scope, "project");
  assert.deepEqual(shortcut.exec, {
    command: "python",
    args: ["${pickFolder:Folder to organize}"],
    cwd: "$workspaceRoot",
    runLocation: "terminal",
  });
  assert.match(shortcut.path, /organize-output[\\/]__main__\.py$/);
});

test("runLibraryScript runs the script in the open project folder, not the extension folder", async () => {
  // The extension and the project are separate folders, as for an installed extension:
  // the entry file belongs to no workspace folder.
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), "sr-ext-"));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "sr-proj-"));
  let uses = 0;
  setUseListener(() => void uses++);
  __resetShell();
  try {
    fs.mkdirSync(path.join(ext, "scripts", "library", "test-script"), { recursive: true });
    fs.writeFileSync(path.join(ext, "scripts", "library", "test-script", "__main__.py"), "", "utf-8");
    fs.mkdirSync(path.join(project, ".saropa"), { recursive: true });
    fs.writeFileSync(path.join(project, ".saropa", "saropa-workspace.json"), "{}", "utf-8");
    __setWorkspaceFolders([{ uri: Uri.file(project), name: "proj", index: 0 }]);

    const script: LibraryScript = {
      ...scriptWithRequirements([]),
      config: { command: REAL_COMMAND, cwd: "$workspaceRoot", runLocation: "terminal" },
    };
    await runLibraryScript(script, ext);

    const terminal = __terminals()[0];
    assert.ok(terminal, "the script was dispatched to a terminal");
    assert.equal(path.resolve(terminal.options.cwd ?? ""), path.resolve(project));
    // The project file the script reads its rating opt-out from.
    assert.equal(
      path.resolve(terminal.options.env?.[PROJECT_FILE_ENV] ?? ""),
      path.resolve(project, ".saropa", "saropa-workspace.json")
    );
    // A library run is started by the user, so it counts toward the rating prompt.
    assert.equal(uses, 1);
  } finally {
    setUseListener(undefined);
    __resetShell();
    fs.rmSync(ext, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});
