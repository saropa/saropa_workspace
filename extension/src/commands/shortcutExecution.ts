import * as vscode from "vscode";
import { ShortcutStore } from "../model/shortcutStore";
import { Shortcut, RoutineMember, shortcutKind, isAnnotationShortcut } from "../model/shortcut";
import {
  runShortcut as execRunShortcut,
  runAction,
  getOutputChannel,
  isRunnable,
  runBlockReason,
  RoutineHooks,
  RunBlockReason,
} from "../exec/runner";
import { processRegistry } from "../exec/processRegistry";
import * as runLock from "../exec/runLock";
import { tappedShortcuts } from "../model/tappedShortcuts";
import { dependencyState } from "../exec/dependencies";
import {
  hasInteractiveTokens,
  resolveRememberedTokens,
  cloneWithResolvedTokens,
} from "../exec/promptTokens";
import { l10n } from "../i18n/l10n";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { fileExists, handleMissingFile } from "./shortcutOpen";
import { orderedShortcuts } from "./shortcutRunPalette";

// The run-execution hub: the single path every "run this shortcut" gesture funnels
// through (single-instance guard, dependency gate, file-vs-action dispatch), plus
// the already-running dialog, run-with-last-params, drag-and-drop run, and the
// routine engine hooks. Split out of pinCommands.ts so the registration file stays a
// thin dispatcher; the open/peek surface lives in pinInteraction, the shortcut-picking
// and creation helpers in pinSelection.

// Defense-in-depth against a stray repeat invocation of the SAME shortcut landing
// within a short window of the first — e.g. a keystroke reaching the tree view the
// instant a run launches, before focus has moved. The terminal-focus fix
// (terminalRunner.ts / actionRunner.ts) addresses the specific cause found so far,
// but this guard is independent of it: it catches any other path that produces the
// same double-invocation symptom. A `force` re-run (Stop-and-re-run / Run anyway,
// chosen from a dialog the user just closed) always bypasses it.
const lastRunAtByShortcutId = new Map<string, number>();
/** A second run of the same shortcut inside this many milliseconds is dropped as a stray double trigger. */
export const REPEAT_INVOCATION_GUARD_MS = 500;

// Drop a removed shortcut's repeat-invocation timestamp. Without this,
// lastRunAtByShortcutId grows by one entry per shortcut ever run and never shrinks —
// over a long-running window this is unbounded memory growth for a churn-heavy
// project. Mirrors runStatusRegistry.clear / clearWatchLastRun, called from the same
// "shortcut removed" call sites.
export function clearLastRunAt(shortcutId: string): void {
  lastRunAtByShortcutId.delete(shortcutId);
}

// `now` is injectable (defaults to Date.now()) purely so the timing logic is
// assertable under node --test without a real 500ms sleep; every production
// caller relies on the default.
export function isRepeatInvocation(shortcutId: string, now: number = Date.now()): boolean {
  const lastRunAt = lastRunAtByShortcutId.get(shortcutId);
  lastRunAtByShortcutId.set(shortcutId, now);
  return lastRunAt !== undefined && now - lastRunAt < REPEAT_INVOCATION_GUARD_MS;
}

/** How runShortcutCommand treats one run, as one object rather than parallel flags. */
export interface RunCommandOptions {
  // Set by the "Run anyway" / "Stop and re-run" choices below to bypass the
  // single-instance guard (the user has explicitly chosen to overlap or has just
  // stopped the prior run). Every other caller leaves it unset.
  readonly force?: boolean;
  // Whether a successful run counts as a use for the rating prompt. Defaults to true:
  // the commands, tree, launcher and panels reach this as a user gesture. Automatic
  // callers (RUN_PIN_AUTO_COMMAND, routine members) pass false.
  readonly countUse?: boolean;
}

/**
 * The single entry point for running a shortcut. Skips annotation rows and
 * repeat triggers, enforces the single-instance guard and prerequisite, then
 * dispatches by kind. `options.force` bypasses the guards after the user chose to
 * overlap or has just stopped the earlier run.
 */
export async function runShortcutCommand(
  store: ShortcutStore,
  shortcut: Shortcut,
  options: RunCommandOptions = {}
): Promise<void> {
  const force = options.force === true;
  const countUse = options.countUse !== false;
  // A comment / separator annotation is not runnable. Inert by design (no run
  // badge, no telemetry) — this guards the command-palette / keybinding paths,
  // since the tree row itself carries no command to reach here.
  if (isAnnotationShortcut(shortcut)) {
    return;
  }
  // Silently drop a repeat invocation of the SAME shortcut within the guard window —
  // deliberately no toast (an exception to "no silent async"): this is noise from a
  // stray double-trigger, not a second distinct user action, so surfacing it would
  // itself be the confusing outcome. A `force` re-run always proceeds.
  if (!force && isRepeatInvocation(shortcut.id)) {
    return;
  }
  // Single-instance guard: a previous run of this shortcut is still in flight (a tracked
  // background run) or its cross-process lock is held elsewhere. Offer the user a
  // choice rather than silently launching a second (no silent async) — unless this
  // is already a forced re-run from one of those choices.
  if (!force) {
    const block = runBlockReason(shortcut);
    if (block) {
      // The use flag goes along so a re-run chosen from the dialog keeps it.
      await handleAlreadyRunning(store, shortcut, { reason: block, countUse });
      return;
    }
  }
  // Running counts as "tapping" the shortcut (clears its untapped dot), the same as
  // opening — every run path funnels through here.
  void tappedShortcuts.mark(shortcut.id);
  // Block the run when a configured prerequisite has not succeeded this session,
  // offering to run it first (WOW #13).
  if (!(await ensureDependency(store, shortcut))) {
    return;
  }
  // Non-file shortcuts (recipes: url/shell/command/macro) run through the action
  // dispatcher rather than the file runner. Not counted here: runAction resolves
  // before a background run ends and after failed commands, macros and routines, so
  // each kind counts itself where its outcome is known.
  if (shortcutKind(shortcut) !== "file") {
    await runAction(shortcut, "manual", countUse);
    return;
  }
  const uri = store.resolveUri(shortcut);
  if (!uri) {
    vscode.window.showWarningMessage(l10n("pin.missingFile", { path: shortcut.path }));
    return;
  }
  // A deleted target cannot run: offer Remove / Reveal instead of failing the
  // spawn with a cryptic shell error.
  if (!(await fileExists(uri))) {
    await handleMissingFile(store, shortcut, uri);
    return;
  }
  // A shortcut with no way to execute (a text doc, markdown, image — anything without
  // an interpreter) should not be flung at the shell on a double-click. Open it
  // instead (opening is itself the visible feedback) and say why "run" did not
  // run, naming the file so the message ties to a concrete shortcut.
  if (!isRunnable(shortcut, uri.fsPath)) {
    const name = shortcutDisplayName(shortcut);
    await vscode.window.showTextDocument(uri, { preview: false });
    vscode.window.showInformationMessage(l10n("run.openedNotRunnable", { name }));
    return;
  }
  await execRunShortcut(shortcut, uri, "manual", { countUse });
}

/** Why a run was blocked, and the use flag a re-run from the dialog keeps. */
interface BlockedRun {
  readonly reason: RunBlockReason;
  readonly countUse: boolean;
}

// A manual run was blocked because the shortcut is already running (or its cross-process
// lock is held). Surface the conflict and let the user choose, naming the shortcut so the
// message ties to a concrete row (no silent async). A same-window "running" block can
// offer Stop-and-re-run (we own the process); a "locked" block by a holder in another
// window / process cannot — we never kill a process we do not own — so it offers only
// Run anyway, and names the holder PID so the user knows what to look for.
async function handleAlreadyRunning(
  store: ShortcutStore,
  shortcut: Shortcut,
  blocked: BlockedRun
): Promise<void> {
  const { reason, countUse } = blocked;
  const name = shortcutDisplayName(shortcut);
  const runAnyway = l10n("run.runAnyway");
  const showOutput = l10n("run.showOutput");

  if (reason === "running") {
    const stopAndRerun = l10n("run.stopAndRerun");
    const choice = await vscode.window.showWarningMessage(
      l10n("run.alreadyRunning", { name }),
      stopAndRerun,
      runAnyway,
      showOutput
    );
    if (choice === stopAndRerun) {
      // Stop the tracked run, wait for it to actually exit, then re-run forced so
      // the relaunch does not see the old process still in the registry.
      if (processRegistry.stop(shortcut.id)) {
        await waitUntilStopped(shortcut.id);
      }
      await runShortcutCommand(store, shortcut, { force: true, countUse });
    } else if (choice === runAnyway) {
      await runShortcutCommand(store, shortcut, { force: true, countUse });
    } else if (choice === showOutput) {
      getOutputChannel().show(true);
    }
    return;
  }

  // locked: a live holder in another window / process owns the shared lock.
  const holder = shortcut.lockName ? runLock.holderOf(shortcut.lockName) : undefined;
  const choice = await vscode.window.showWarningMessage(
    l10n("run.alreadyLocked", {
      name,
      lock: shortcut.lockName ?? "",
      pid: holder?.pid ?? 0,
    }),
    runAnyway,
    showOutput
  );
  if (choice === runAnyway) {
    await runShortcutCommand(store, shortcut, { force: true, countUse });
  } else if (choice === showOutput) {
    getOutputChannel().show(true);
  }
}

// Resolve once a shortcut's tracked process has cleared, so a Stop-and-re-run does not
// relaunch while the old child is still exiting. Bounded by a timeout so a process
// that refuses to die never hangs the command — the registry independently escalates
// a graceful stop to a forced kill, so the wait is a courtesy, not the killer.
function waitUntilStopped(shortcutId: string, timeoutMs = 6000): Promise<void> {
  if (!processRegistry.isRunning(shortcutId)) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const done = (): void => {
      sub.dispose();
      clearTimeout(timer);
      resolve();
    };
    const sub = processRegistry.onDidChange(() => {
      if (!processRegistry.isRunning(shortcutId)) {
        done();
      }
    });
    const timer = setTimeout(done, timeoutMs);
  });
}

// Gate a run on the shortcut's prerequisite (WOW #13). Returns true when the shortcut may run
// (no dependency, or it succeeded this session). When the prerequisite has not yet
// succeeded, blocks with a warning that names it and offers to run it first, then
// returns false so the gated shortcut does not run this time.
async function ensureDependency(store: ShortcutStore, shortcut: Shortcut): Promise<boolean> {
  const { pendingDependencyId } = dependencyState(shortcut, (id) => store.findShortcut(id));
  if (!pendingDependencyId) {
    return true;
  }
  const dep = store.findShortcut(pendingDependencyId);
  const depName = dep
    ? shortcutDisplayName(dep)
    : pendingDependencyId;
  const name = shortcutDisplayName(shortcut);
  const runDep = l10n("depends.runAction", { dep: depName });
  const choice = await vscode.window.showWarningMessage(
    l10n("depends.blocked", { name, dep: depName }),
    runDep
  );
  // Offer to satisfy the prerequisite now; the user re-runs the gated shortcut once it
  // succeeds. Not chained automatically — the prerequisite may itself prompt, take
  // time, or fail, and silently cascading runs would be surprising.
  if (choice === runDep && dep) {
    await runShortcutCommand(store, dep);
  }
  return false;
}

// Run a parameterized shortcut reusing the values entered last time, without re-asking
// (roadmap WOW #7 — the "force run" the un-capturable Alt+double-click stood for).
// For a shortcut with no interactive tokens it is just a normal run. For one with tokens,
// each token resolves from memory; only a token never answered for this shortcut still
// prompts (so a first bypass works and is then remembered). Canceling that one
// needed prompt aborts with nothing run. The resolved clone shares the shortcut's id, so
// uri resolution, telemetry, and the missing-file path are identical to a normal run.
export async function runWithLastParams(store: ShortcutStore, shortcut: Shortcut): Promise<void> {
  if (!hasInteractiveTokens(shortcut)) {
    await runShortcutCommand(store, shortcut);
    return;
  }
  const values = await resolveRememberedTokens(shortcut);
  if (values === undefined) {
    const name = shortcutDisplayName(shortcut);
    vscode.window.showInformationMessage(l10n("run.canceledPromptToast", { name }));
    return;
  }
  await runShortcutCommand(store, cloneWithResolvedTokens(shortcut, values));
}

// Whether a shortcut's run config already references the $droppedFile token, so a
// drag-and-drop run knows whether to inject the path via the token (the user placed
// it where they want) or append it as a trailing argument (a plain script that just
// expects the file as its last arg).
function execReferencesDroppedFile(exec: Shortcut["exec"]): boolean {
  const strings = [exec?.command ?? "", ...(exec?.args ?? [])];
  return strings.some((s) => s.includes("$droppedFile"));
}

// Run a script shortcut against a file dropped onto it from the Explorer (WOW #8). The
// dropped path is exposed as the $droppedFile token; if the shortcut does not reference
// that token, the path is appended as a trailing argument so a plain script still
// receives the file. The stored shortcut is untouched — the appended arg applies to this
// run only. A non-file or non-runnable shortcut is a no-op with a naming message.
export async function runShortcutOnDroppedFile(
  store: ShortcutStore,
  shortcut: Shortcut,
  droppedFsPath: string
): Promise<void> {
  void tappedShortcuts.mark(shortcut.id);
  const name = shortcutDisplayName(shortcut);
  if (shortcutKind(shortcut) !== "file") {
    return;
  }
  const uri = store.resolveUri(shortcut);
  if (!uri) {
    vscode.window.showWarningMessage(l10n("pin.missingFile", { path: shortcut.path }));
    return;
  }
  if (!(await fileExists(uri))) {
    await handleMissingFile(store, shortcut, uri);
    return;
  }
  if (!isRunnable(shortcut, uri.fsPath)) {
    vscode.window.showInformationMessage(l10n("drop.notRunnable", { name }));
    return;
  }
  // Inject the token; append it only when the shortcut does not already place it.
  const effectiveShortcut: Shortcut = execReferencesDroppedFile(shortcut.exec)
    ? shortcut
    : {
        ...shortcut,
        exec: { ...shortcut.exec, args: [...(shortcut.exec?.args ?? []), "$droppedFile"] },
      };
  // A drop is a user gesture, so the run counts; it bypasses runShortcutCommand, so the
  // flag is passed here.
  await execRunShortcut(effectiveShortcut, uri, "manual", {
    extraTokens: { droppedFile: droppedFsPath },
    countUse: true,
  });
}

// Build the hooks the routine engine needs (runner.ts cannot import the store /
// command layer without a cycle, so they are injected at activation). resolveMember
// finds the live member shortcut across both scopes — by recipeId first (survives the
// recipe -> promoted-shortcut transition and reloads), then by shortcut id (a member
// hand-composed from a non-recipe stored shortcut). runMember reuses the canonical
// single-shortcut path so a member runs exactly as it does from the tree.
export function createRoutineHooks(store: ShortcutStore): RoutineHooks {
  return {
    resolveMember(member: RoutineMember): Shortcut | undefined {
      const shortcuts = orderedShortcuts(store);
      const byRecipe = member.recipeId
        ? shortcuts.find((p) => p.recipeId === member.recipeId)
        : undefined;
      if (byRecipe) {
        return byRecipe;
      }
      return member.pinId ? shortcuts.find((p) => p.id === member.pinId) : undefined;
    },
    runMember(shortcut: Shortcut): Promise<void> {
      // Members never count: the routine counts once for the whole run, and a
      // scheduled routine's members must not count at all.
      return runShortcutCommand(store, shortcut, { countUse: false });
    },
  };
}

// Re-exported so callers keep importing it from the run-execution hub.
export { newRoutineFromSelection } from "./routineFromSelection";
