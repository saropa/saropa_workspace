// Chain engine (recipe chaining + special events). The exported pure helper
// toBackground is the force-to-background shortcut clone the idle path and the
// cross-file watch links reuse: these cases cover its two shapes (a file shortcut vs a
// recipe-action shortcut) and prove it never mutates the stored shortcut. The
// ChainRunner class is covered below for its routing: each automatic run it starts goes
// through the automatic run command, observed through the stub's recorded commands.

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, __recordedCommands, __resetRecordedCommands } from "./_stub/vscode";
import { toBackground, ChainRunner } from "../exec/chainRunner";
import { RUN_PIN_AUTO_COMMAND } from "../exec/runUse";
import { shortcutEvents } from "../exec/shortcutEvents";
import { systemEvents } from "../exec/systemEvents";
import type { IdleMonitor } from "../exec/idleMonitor";
import type { ShortcutStore } from "../model/shortcutStore";
import type { Shortcut } from "../model/shortcut";

function fileShortcut(over: Partial<Shortcut> = {}): Shortcut {
  return {
    id: "p1",
    path: "build.sh",
    scope: "project",
    order: 0,
    ...over,
  } as Shortcut;
}

test("a file pin is forced to the background run location", () => {
  const shortcut = fileShortcut({
    exec: { command: "bash", useIntegratedTerminal: true },
  });

  const bg = toBackground(shortcut);

  assert.equal(bg.exec?.runLocation, "background", "the run is routed off the terminal");
  assert.equal(
    bg.exec?.useIntegratedTerminal,
    undefined,
    "the deprecated terminal flag is cleared so the two sources cannot disagree"
  );
  assert.equal(bg.exec?.command, "bash", "the rest of the exec config is preserved");
});

test("a file pin with no exec still gets a background exec config", () => {
  const shortcut = fileShortcut();

  const bg = toBackground(shortcut);

  assert.equal(bg.exec?.runLocation, "background");
  assert.equal(bg.exec?.useIntegratedTerminal, undefined);
});

test("a recipe-action pin gets its action's integrated-terminal flag cleared", () => {
  // A shell recipe carries the terminal flag on its action, not exec; toBackground
  // clears that path instead so an idle/auto run never steals the terminal.
  const shortcut = fileShortcut({
    action: { kind: "shell", shellCommand: "npm test", useIntegratedTerminal: true },
  });

  const bg = toBackground(shortcut);

  assert.equal(
    bg.action?.useIntegratedTerminal,
    false,
    "the action's terminal flag is forced off"
  );
  assert.equal(bg.action?.shellCommand, "npm test", "the action's command is preserved");
  assert.equal(
    bg.exec,
    undefined,
    "a recipe pin's exec is left untouched (the action branch is taken)"
  );
});

test("toBackground returns a clone and never mutates the stored pin", () => {
  const shortcut = fileShortcut({
    exec: { command: "node", useIntegratedTerminal: true },
  });

  const bg = toBackground(shortcut);

  assert.notEqual(bg, shortcut, "a fresh object is returned");
  assert.equal(
    shortcut.exec?.useIntegratedTerminal,
    true,
    "the original pin's exec is unchanged — the override applies to this run only"
  );
  assert.equal(shortcut.exec?.runLocation, undefined, "the stored pin keeps its own location");
});

// --- ChainRunner routing: every automatic run goes through the automatic run command ---
//
// A chain follower, a system-event trigger and an idle trigger are runs the user did
// not start, so they must launch through RUN_PIN_AUTO_COMMAND (which never counts toward
// the rating prompt) and never through saropaWorkspace.runPin (which does). The stub's
// executeCommand records each launch, so the routing is observable without a host. The
// store and idle monitor are minimal fakes: the runner only lists, finds and listens.

/** A store fake over a fixed shortcut list: the four members ChainRunner reads. */
function fakeStore(shortcuts: Shortcut[]): ShortcutStore {
  return {
    getProjectShortcuts: () => shortcuts,
    getGlobalShortcuts: () => [],
    findShortcut: (id: string) => shortcuts.find((s) => s.id === id),
    onDidChange: () => ({ dispose: () => undefined }),
  } as unknown as ShortcutStore;
}

/** An idle monitor fake whose idle event the test fires directly. */
function fakeIdle(): { monitor: IdleMonitor; goIdle: EventEmitter<number> } {
  const goIdle = new EventEmitter<number>();
  const monitor = { onDidGoIdle: goIdle.event, setThresholds: () => undefined } as unknown as IdleMonitor;
  return { monitor, goIdle };
}

/** The commands recorded since the last reset, as [command id, shortcut id] pairs. */
function launches(): Array<[string, string]> {
  return __recordedCommands().map((c): [string, string] => [c.command, (c.args[0] as Shortcut | undefined)?.id ?? ""]);
}

test("a shortcut chained after another runs through the automatic run command", () => {
  __resetRecordedCommands();
  const source = fileShortcut({ id: "chain-src" });
  const follower = fileShortcut({ id: "chain-follower", triggers: [{ kind: "pin", pinId: "chain-src" }] });
  const { monitor } = fakeIdle();
  const runner = new ChainRunner(fakeStore([source, follower]), monitor);
  try {
    shortcutEvents.fireComplete("chain-src", "success");
    assert.deepEqual(launches(), [[RUN_PIN_AUTO_COMMAND, "chain-follower"]]);
  } finally {
    runner.dispose();
    __resetRecordedCommands();
  }
});

test("a system-event trigger runs through the automatic run command", () => {
  __resetRecordedCommands();
  const onPush = fileShortcut({ id: "chain-on-push", triggers: [{ kind: "event", event: "gitPush" }] });
  const { monitor } = fakeIdle();
  const runner = new ChainRunner(fakeStore([onPush]), monitor);
  try {
    systemEvents.fire("gitPush");
    assert.deepEqual(launches(), [[RUN_PIN_AUTO_COMMAND, "chain-on-push"]]);
  } finally {
    runner.dispose();
    __resetRecordedCommands();
  }
});

test("an idle trigger runs through the automatic run command, forced to the background", () => {
  __resetRecordedCommands();
  const onIdle = fileShortcut({ id: "chain-on-idle", exec: { command: "node" }, triggers: [{ kind: "idle", minutes: 5 }] });
  const { monitor, goIdle } = fakeIdle();
  const runner = new ChainRunner(fakeStore([onIdle]), monitor);
  try {
    goIdle.fire(5);
    assert.deepEqual(launches(), [[RUN_PIN_AUTO_COMMAND, "chain-on-idle"]]);
    const launched = __recordedCommands()[0]?.args[0] as Shortcut | undefined;
    assert.equal(launched?.exec?.runLocation, "background");
  } finally {
    runner.dispose();
    __resetRecordedCommands();
  }
});
