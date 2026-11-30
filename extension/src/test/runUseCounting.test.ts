// Tests for which runs count as a use for the rating prompt. Each run path reports a use
// through recordUse() where it learns its own outcome; a counting listener stands in for
// the prompt. Background and report runs spawn real node child processes, so their exit
// codes decide the outcome end to end. Covers: success-only counting per action kind,
// at most one count per user action, and routine members and scheduled or automatic
// runs never counting, a routine with a failed command member not counting, and a scan
// that pins which call sites may launch the counting runPin command. The library-script
// run is covered in scriptRunner.test.ts; the chain engine's routing in chainRunner.test.ts.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import * as os from "node:os";
import type * as vscode from "vscode";
import {
  Uri, __setWorkspaceFolders, __resetConfig, __setConfig, __failCommands, __setExternalOpenResult, __resetEnv,
  __terminals, __resetShell, __resetInfo,
} from "./_stub/vscode";
import { fakeContext } from "./_stub/context";
import { setUseListener, recordUse, RUN_PIN_AUTO_COMMAND } from "../exec/runUse";
import { runShortcut, runAction } from "../exec/runner";
import { runInBackground } from "../exec/backgroundRunner";
import { runStatusRegistry } from "../exec/runStatus";
import { setRoutineHooks } from "../exec/routineRunner";
import { runShortcutCommand, createRoutineHooks } from "../commands/shortcutExecution";
import { ShortcutStore } from "../model/shortcutStore";
import type { Shortcut } from "../model/shortcut";
import { settle } from "./settle";

let uses = 0;
let tmpDir: string;
let n = 0;

const id = (): string => `use-${process.pid}-${++n}`;
const nodeCmd = (code: string): string => `node -e "${code}"`;

/** Waits until a tracked run with this id has recorded its outcome. */
const ended = (pinId: string): Promise<void> => settle(() => runStatusRegistry.get(pinId) !== undefined, 10000);

beforeEach(() => {
  uses = 0;
  setUseListener(() => void uses++);
  __resetShell();
  __resetConfig();
  // Run toasts would only add noise to the recorded info messages.
  __setConfig("saropaWorkspace", "showRunToasts", false);
  tmpDir = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "sw-uses-")).replace(/\\/g, "/");
  __setWorkspaceFolders([{ uri: Uri.file(tmpDir), name: "proj", index: 0 }]);
});

afterEach(() => {
  setUseListener(undefined);
  __failCommands([]);
  __resetEnv();
  __resetShell();
  __resetInfo();
  __resetConfig();
  __setWorkspaceFolders(undefined);
  nodeFs.rmSync(tmpDir, { recursive: true, force: true });
});

function action(over: Partial<Shortcut>): Shortcut {
  return { id: id(), path: "", scope: "project", order: 0, ...over } as Shortcut;
}

test("recordUse is a no-op without a listener, and a throwing listener never escapes", () => {
  setUseListener(undefined);
  assert.doesNotThrow(() => recordUse());
  setUseListener(() => {
    throw new Error("prompt broke");
  });
  assert.doesNotThrow(() => recordUse());
});

test("the automatic run command id is the internal runPinAuto", () => {
  assert.equal(RUN_PIN_AUTO_COMMAND, "saropaWorkspace.runPinAuto");
});

test("a background run counts once on success, not on failure, and not without the flag", async () => {
  const ok = id();
  await runInBackground(nodeCmd("process.exit(0)"), tmpDir, undefined, "Ok", ok, undefined, undefined, undefined, undefined, true);
  await ended(ok);
  assert.equal(uses, 1);

  const failed = id();
  await runInBackground(nodeCmd("process.exit(3)"), tmpDir, undefined, "Bad", failed, undefined, undefined, undefined, undefined, true);
  await ended(failed);
  assert.equal(uses, 1, "a failed run does not count");

  const auto = id();
  await runInBackground(nodeCmd("process.exit(0)"), tmpDir, undefined, "Auto", auto);
  await ended(auto);
  assert.equal(uses, 1, "a run without the flag does not count");
});

test("a background file run started by the user counts exactly once, after it ends", async () => {
  nodeFs.writeFileSync(`${tmpDir}/ok.js`, "process.exit(0)\n");
  const shortcut = action({ path: "ok.js", exec: { command: "node", runLocation: "background" } });
  await runShortcut(shortcut, Uri.file(`${tmpDir}/ok.js`) as unknown as vscode.Uri, "manual", { countUse: true });
  assert.equal(uses, 0, "nothing is counted at dispatch");
  await ended(shortcut.id);
  assert.equal(uses, 1);
});

test("a terminal file run counts at dispatch; a scheduled one never counts", async () => {
  nodeFs.writeFileSync(`${tmpDir}/t.js`, "\n");
  const uri = Uri.file(`${tmpDir}/t.js`) as unknown as vscode.Uri;
  await runShortcut(action({ path: "t.js", exec: { command: "node", runLocation: "terminal" } }), uri, "manual", { countUse: true });
  assert.equal(uses, 1);
  await runShortcut(action({ path: "t.js", exec: { command: "node", runLocation: "terminal" } }), uri, "scheduled");
  assert.equal(uses, 1);
  assert.equal(__terminals().length, 2, "both runs were dispatched");
});

test("a background shell action counts once on success only", async () => {
  const ok = action({ action: { kind: "shell", shellCommand: nodeCmd("process.exit(0)"), useIntegratedTerminal: false } });
  await runAction(ok, "manual", true);
  await ended(ok.id);
  assert.equal(uses, 1);

  const bad = action({ action: { kind: "shell", shellCommand: nodeCmd("process.exit(2)"), useIntegratedTerminal: false } });
  await runAction(bad, "manual", true);
  await ended(bad.id);
  assert.equal(uses, 1);
});

test("a report shell action counts on exit 0 and not on a failed exit", async () => {
  const ok = action({ action: { kind: "shell", shellCommand: nodeCmd("console.log(1)"), reportFile: "reports/ok.md" } });
  await runAction(ok, "manual", true);
  assert.equal(uses, 1);
  assert.equal(nodeFs.existsSync(`${tmpDir}/reports/ok.md`), true);

  const bad = action({ action: { kind: "shell", shellCommand: nodeCmd("process.exit(4)"), reportFile: "reports/bad.md" } });
  await runAction(bad, "manual", true);
  assert.equal(uses, 1);
});

test("a command action counts when the command ran and not when it threw", async () => {
  await runAction(action({ action: { kind: "command", commandId: "test.ok" } }), "manual", true);
  assert.equal(uses, 1);
  __failCommands(["test.missing"]);
  await runAction(action({ action: { kind: "command", commandId: "test.missing" } }), "manual", true);
  assert.equal(uses, 1);
});

test("a macro counts only when no step failed", async () => {
  await runAction(action({ action: { kind: "macro", steps: [{ kind: "command", commandId: "test.ok" }] } }), "manual", true);
  assert.equal(uses, 1);
  __failCommands(["test.missing"]);
  const steps = [{ kind: "command" as const, commandId: "test.ok" }, { kind: "command" as const, commandId: "test.missing" }];
  await runAction(action({ action: { kind: "macro", steps } }), "manual", true);
  assert.equal(uses, 1);
});

test("a url action counts when the host opened it and not when it refused", async () => {
  await runAction(action({ action: { kind: "url", url: "https://a.test/" } }), "manual", true);
  assert.equal(uses, 1);
  __setExternalOpenResult(false);
  await runAction(action({ action: { kind: "url", url: "https://b.test/" } }), "manual", true);
  assert.equal(uses, 1);
});

test("an action run without the flag, or a scheduled one, never counts", async () => {
  await runAction(action({ action: { kind: "url", url: "https://a.test/" } }));
  await runAction(action({ action: { kind: "url", url: "https://a.test/" } }), "scheduled");
  assert.equal(uses, 0);
});

test("a routine counts once when every member succeeded, members never count, and a failed member stops the count", async () => {
  const store = new ShortcutStore(fakeContext());
  await store.init();
  const okMember = action({ label: "Open", action: { kind: "url", url: "https://a.test/" } });
  // The real runMember (runShortcutCommand with counting off); resolution is faked so
  // the member need not live in the store. An unknown id resolves to nothing, which the
  // routine scores as a failed member.
  const hooks = createRoutineHooks(store);
  setRoutineHooks({ resolveMember: (m) => (m.pinId === okMember.id ? okMember : undefined), runMember: hooks.runMember });

  await runAction(action({ label: "Morning", action: { kind: "routine", members: [{ pinId: okMember.id }] } }), "manual", true);
  assert.equal(uses, 1, "one use for the routine, none for its url member");

  await runAction(action({ label: "Evening", action: { kind: "routine", members: [{ pinId: "gone" }] } }), "manual", true);
  assert.equal(uses, 1, "a routine with a failed member does not count");
  store.dispose();
});

test("runShortcutCommand counts a user run by default and not with counting off", async () => {
  const store = new ShortcutStore(fakeContext());
  await store.init();
  await runShortcutCommand(store, action({ action: { kind: "url", url: "https://a.test/" } }));
  assert.equal(uses, 1);
  await runShortcutCommand(store, action({ action: { kind: "url", url: "https://a.test/" } }), { countUse: false });
  assert.equal(uses, 1);
  store.dispose();
});

test("a routine whose command member threw does not count, and the routine reads as failed", async () => {
  const store = new ShortcutStore(fakeContext());
  await store.init();
  // The command runner catches the throw, so without the failure note the routine
  // would score this member "dispatched" and count a clean run.
  __failCommands(["test.missing"]);
  const badMember = action({ label: "Broken", action: { kind: "command", commandId: "test.missing" } });
  const hooks = createRoutineHooks(store);
  setRoutineHooks({ resolveMember: (m) => (m.pinId === badMember.id ? badMember : undefined), runMember: hooks.runMember });

  const routine = action({ label: "Night", action: { kind: "routine", members: [{ pinId: badMember.id }] } });
  await runAction(routine, "manual", true);
  assert.equal(uses, 0, "a routine with a failed command member does not count");
  assert.equal(runStatusRegistry.get(routine.id)?.outcome, "failure");
  store.dispose();
});

// The automatic run paths launch through executeCommand, so a regression that points
// one back at saropaWorkspace.runPin would silently count unattended runs (the overnight
// run has no cheap behavioral entry point: it is timer- and clock-driven). This scan
// pins the complete list of runPin launch sites to the user gestures they serve.
test("only user-gesture call sites launch saropaWorkspace.runPin; automatic ones use runPinAuto", () => {
  const srcDir = nodePath.resolve(__dirname, "..", "..", "src");
  const sources: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of nodeFs.readdirSync(dir, { withFileTypes: true })) {
      const full = nodePath.join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== "test") {
        walk(full);
      } else if (entry.name.endsWith(".ts")) {
        sources.push(full);
      }
    }
  };
  walk(srcDir);
  const relative = (file: string): string => nodePath.relative(srcDir, file).replace(/\\/g, "/");
  const launchesRunPin = /executeCommand\(\s*"saropaWorkspace\.runPin"/;
  const launchesAuto = /executeCommand\(\s*RUN_PIN_AUTO_COMMAND/;
  const runPinSites = sources.filter((f) => launchesRunPin.test(nodeFs.readFileSync(f, "utf8"))).map(relative).sort();
  // Double click in the tree, the Release Board run button, the planner and schedule panels.
  assert.deepEqual(runPinSites, [
    "commands/releaseBoardCommands.ts",
    "extension.ts",
    "views/plannerPanelMessages.ts",
    "views/schedulePanel.ts",
  ]);
  const autoSites = sources.filter((f) => launchesAuto.test(nodeFs.readFileSync(f, "utf8"))).map(relative).sort();
  assert.deepEqual(autoSites, [
    "activation/activationHelpers.ts",
    "commands/boardOvernight.ts",
    "commands/bootSequence.ts",
    "exec/branchSets.ts",
    "exec/chainRunner.ts",
  ]);
});
