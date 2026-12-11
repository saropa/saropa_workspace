import * as vscode from "vscode";
import { ShortcutStore } from "../model/shortcutStore";
import { getOutputChannel } from "../exec/runner";
import { processRegistry } from "../exec/processRegistry";
import { runOutputs } from "../exec/runOutputs";
import { promptMemory } from "../exec/promptMemory";
import { encodeShortcutLink } from "../import/shareLink";
import { configureRun } from "./configureRun";
import { runWith } from "./runWith";
import { ConfigureRunPanel } from "../views/configureRunPanel";
import { SetParamsPanel } from "../views/setParamsPanel";
import { configureSchedule } from "./configureSchedule";
import { ScheduleEditorPanel } from "../views/scheduleEditorPanel";
import { configureTriggers } from "./configureTriggers";
import { configureWatchLink } from "./configureWatchLink";
import { shortcutUntil, shortcutUntilBranchChange, clearShortcutExpiry } from "./configureExpiry";
import { configureAppearance } from "./configureAppearance";
import { CustomizePanel } from "../views/customizePanel";
import { tagShortcut } from "./tagShortcut";
import { setMetric } from "./setMetric";
import { simulateRun } from "./simulateRun";
import { diffLastRuns } from "./diffRuns";
import { useAsTemplate } from "./templateShortcut";
import { duplicateWithArgs } from "./duplicateWithArgs";
import {
  newFileHere,
  duplicateFile,
  renameFileOnDisk,
  copyFileTo,
  deleteFile,
  toggleFileLock,
} from "./fileOps";
import { l10n } from "../i18n/l10n";
import { toggleBranchLink } from "./shortcutToggles";
import { unlessShared } from "./sharedIdRepair";
import { runShortcutOnDroppedFile } from "./shortcutExecution";
import { asShortcut, pathToCopy } from "./shortcutArgResolution";
import { shortcutUri } from "./shortcutAddRemove";
import { shortcutCommandRegistrar } from "./registerHelpers";
import { shortcutDisplayName } from "../model/shortcutDisplayName";

// Per-shortcut configuration and lifecycle command registrations (rename, run config,
// schedule/triggers/watch links, pause, expiry, appearance, tags, branch link,
// metric, file operations, stop/kill, remove, copy). Split out of pinCommands so the
// main registrar stays under the size cap; registerShortcutCommands calls this. The
// guard-only handlers use regShortcut (resolve the argument to a shortcut, run only when
// present); handlers needing extra args or a no-shortcut branch use reg directly.
export function registerPinConfigCommands(
  context: vscode.ExtensionContext,
  store: ShortcutStore
): void {
  // Thin orchestrator: the registrations are grouped by concern into the helpers below so
  // no single function breaches the length cap. Commands are independent, so grouping is
  // for readability only.
  registerRunConfigCommands(context, store);
  registerFileOpCommands(context, store);
  registerProcessControlCommands(context);
  registerScheduleTriggerCommands(context, store);
  registerLifecycleCommands(context, store);
}

// Rename, the run-config editors (webview + Quick QuickPick), Run with…, the dry-run
// audit, and drag-a-file-onto-a-shortcut execution.
function registerRunConfigCommands(
  context: vscode.ExtensionContext,
  store: ShortcutStore
): void {
  const { reg, regShortcut } = shortcutCommandRegistrar(context);

  // Every command here that writes or removes by id goes through unlessShared.
  regShortcut("saropaWorkspace.renamePin", unlessShared(store, async (shortcut) => {
    const current = shortcutDisplayName(shortcut);
    const label = await vscode.window.showInputBox({
      prompt: l10n("pin.renamePrompt", { name: current }),
      value: shortcut.label ?? "",
    });
    if (label !== undefined) {
      await store.renameShortcut(shortcut, label);
    }
  }));

  // Default run-parameters editor is the webview form (every field visible at once, a
  // live command preview, and the administrator toggle shown inline instead of hidden
  // until External is picked). The keyboard-only hub-and-spoke QuickPick stays reachable
  // as the "Quick" variant for a fast edit without leaving the keyboard.
  regShortcut("saropaWorkspace.configureRun", unlessShared(store, (shortcut) =>
    ConfigureRunPanel.show(context, store, shortcut)
  ));
  regShortcut("saropaWorkspace.configureRunQuick", unlessShared(store, (shortcut) => configureRun(store, shortcut)));

  // "Set Params…": edit a parameterized shortcut's remembered ${prompt:}/${pick:}/
  // ${pickFolder:} values directly, without running it. A shortcut with no
  // interactive tokens gets a named "nothing to set" toast instead of an empty form
  // (see SetParamsPanel.show), so this stays offered on every shortcut rather than
  // needing its own contextValue gate.
  regShortcut("saropaWorkspace.setPinParams", (shortcut) => SetParamsPanel.show(shortcut));

  // "Run with…": pick an interpreter detected on this machine (or browse for one),
  // persist it as the shortcut's runtime, and run — the no-JSON, no-typing way to set
  // how a pinned script runs. The Configure Run panel offers the same choices as chips;
  // this is the fast right-click / palette path.
  regShortcut("saropaWorkspace.runWith", unlessShared(store, (shortcut) => runWith(store, shortcut)));

  // "Duplicate with Argument": copy a file shortcut into a new run variant with a
  // different argument line and its own name, without touching the file on disk. The
  // no-typing way to keep both "run with -o" and the plain run side by side.
  regShortcut("saropaWorkspace.duplicateWithArgs", unlessShared(store, (shortcut) =>
    duplicateWithArgs(store, shortcut)
  ));

  // Dry-run audit: show the exact command/cwd/env/location a run would use, in a
  // read-only Markdown preview, without executing anything. Available on every shortcut
  // kind (file, recipe, auto) since auditing a shared macro before running it is
  // the point.
  regShortcut("saropaWorkspace.simulateRun", (shortcut) => simulateRun(store, shortcut));

  // Drag-and-drop execution: run a script shortcut against a file dropped onto it from
  // the Explorer (WOW #8). Invoked by the tree's drop controller with the shortcut and
  // the dropped file's path — two arguments, so it stays a plain reg.
  reg("saropaWorkspace.runPinOnFile", async (shortcutArg: unknown, fsPath: unknown) => {
    const shortcut = asShortcut(shortcutArg);
    if (shortcut && typeof fsPath === "string") {
      await runShortcutOnDroppedFile(store, shortcut, fsPath);
    }
  });
}

// File operations on a shortcut's target (new sibling, duplicate, rename, copy, delete,
// lock), the last-runs diff, the template duplicator, the share-link copy, and adding an
// external file as a global shortcut.
function registerFileOpCommands(
  context: vscode.ExtensionContext,
  store: ShortcutStore
): void {
  const { reg, regShortcut } = shortcutCommandRegistrar(context);

  // Filesystem operations on a shortcut's file, so the Shortcuts view doubles as a light
  // file manager: create a sibling, duplicate, rename (re-pointing the shortcut), copy
  // elsewhere, and delete-to-trash. Each acts on the shortcut's resolved file; a
  // non-file shortcut is rejected with a naming message inside the handler.
  regShortcut("saropaWorkspace.newFileHere", (shortcut) => newFileHere(store, shortcut));
  regShortcut("saropaWorkspace.duplicateFile", (shortcut) => duplicateFile(store, shortcut));
  regShortcut("saropaWorkspace.renameFileOnDisk", (shortcut) => renameFileOnDisk(store, shortcut));
  regShortcut("saropaWorkspace.copyFileTo", (shortcut) => copyFileTo(store, shortcut));
  regShortcut("saropaWorkspace.deleteFile", (shortcut) => deleteFile(store, shortcut));
  // Lock / unlock the shortcut's file read-only attribute at the filesystem level (a
  // single toggle — the lock state is an OS attribute read live, not stored on the shortcut).
  regShortcut("saropaWorkspace.toggleFileLock", (shortcut) => toggleFileLock(store, shortcut));

  // Diff a shortcut's last two background-run outputs to see what changed (WOW #20).
  regShortcut("saropaWorkspace.diffLastRuns", (shortcut) => diffLastRuns(shortcut));

  // Duplicate a file shortcut's target into a new file with a casing-aware rename, then
  // open it — the "template" boilerplate-buster (WOW #27).
  regShortcut("saropaWorkspace.useAsTemplate", (shortcut) => useAsTemplate(store, shortcut));

  // Copy a clickable Saropa import link for a shortcut to the clipboard, so its exact
  // configuration can be shared and re-imported in one click (WOW #4). The link
  // carries only the shortcut's configuration, never its id/scope — see shareLink.
  regShortcut("saropaWorkspace.copyPinLink", async (shortcut) => {
    const name = shortcutDisplayName(shortcut);
    await vscode.env.clipboard.writeText(encodeShortcutLink(shortcut));
    vscode.window.showInformationMessage(l10n("share.copied", { name }));
  });

  // Add any file on disk — including one outside this workspace, in another repo —
  // as a global shortcut, without opening a second VS Code window (the "wormhole",
  // WOW #21). shortcutUri reports the result and offers run targets, the same as adding
  // a file from the editor. No shortcut argument, so it stays a plain reg.
  reg("saropaWorkspace.pinExternalFile", async () => {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: l10n("external.openLabel"),
      title: l10n("external.title"),
    });
    if (picked && picked.length > 0) {
      await shortcutUri(store, picked[0], "global");
    }
  });
}

// Process control for a running shortcut: graceful stop and the force-kill escape hatch.
// Takes no store: both commands act on the process registry by shortcut id.
function registerProcessControlCommands(context: vscode.ExtensionContext): void {
  const { regShortcut } = shortcutCommandRegistrar(context);

  regShortcut("saropaWorkspace.stopPin", (shortcut) => {
    const name = shortcutDisplayName(shortcut);
    // Graceful stop: the shortcut shows a "stopping…" badge until the process exits,
    // and the registry auto-escalates to a forced kill if it does not.
    const stopping = processRegistry.stop(shortcut.id);
    if (stopping) {
      getOutputChannel().appendLine(
        l10n("run.stopped", { time: new Date().toLocaleString(), name })
      );
      vscode.window.showInformationMessage(l10n("run.stopMessage", { name }));
    } else {
      vscode.window.showInformationMessage(l10n("run.notRunning", { name }));
    }
  });

  // Force-kill the escape hatch: when a graceful Stop does not take, terminate the
  // process tree immediately.
  regShortcut("saropaWorkspace.forceKillPin", (shortcut) => {
    const name = shortcutDisplayName(shortcut);
    const killed = processRegistry.forceKill(shortcut.id);
    if (killed) {
      getOutputChannel().appendLine(
        l10n("run.forceKilled", { time: new Date().toLocaleString(), name })
      );
      vscode.window.showInformationMessage(l10n("run.forceKillMessage", { name }));
    } else {
      vscode.window.showInformationMessage(l10n("run.notRunning", { name }));
    }
  });
}

// Schedule editors (webview + Quick QuickPick), trigger configuration, and cross-file
// watch links.
function registerScheduleTriggerCommands(
  context: vscode.ExtensionContext,
  store: ShortcutStore
): void {
  const { regShortcut } = shortcutCommandRegistrar(context);

  // Default schedule editor is the webview form (every field visible at once, live
  // next-run preview); the keyboard-only QuickPick wizard stays reachable as the
  // "Quick" variant for a fast edit without leaving the keyboard.
  regShortcut("saropaWorkspace.configureSchedule", unlessShared(store, (shortcut) =>
    ScheduleEditorPanel.show(context, store, shortcut)
  ));
  regShortcut("saropaWorkspace.configureScheduleQuick", unlessShared(store, (shortcut) =>
    configureSchedule(store, shortcut)
  ));

  // Schedule a detected recipe from the launcher: a recipe stores nothing, so a schedule
  // cannot persist on it. Adopt it first, then open the schedule editor on the stored copy
  // (pre-filled from the recipe's own schedule when it carries one — e.g. a "daily 09:00"
  // recommendation — so the user confirms or edits the time and saves to enable). Silent
  // when promotion does nothing or the new shortcut cannot be resolved; promoteRecipe's own
  // adoption is the visible outcome in that path.
  regShortcut("saropaWorkspace.scheduleRecipe", async (recipe) => {
    const newId = await store.promoteRecipeReturningId(recipe);
    if (!newId) {
      return;
    }
    const promoted = store.findShortcut(newId);
    if (!promoted) {
      return;
    }
    // Not awaited: show() is synchronous and returns nothing.
    ScheduleEditorPanel.show(context, store, promoted);
  });
  regShortcut("saropaWorkspace.configureTriggers", unlessShared(store, (shortcut) => configureTriggers(store, shortcut)));

  // Cross-file watch links (#25): link this shortcut to one or more file globs so saving
  // a matching file runs the shortcut in the background (e.g. save schema.graphql, run the
  // generate-types shortcut). Distinct from the own-file run-on-save toggle in Configure Run.
  regShortcut("saropaWorkspace.configureWatchLink", unlessShared(store, (shortcut) => configureWatchLink(store, shortcut)));
}

// Lifecycle and presentation: pause/unpause, expiry (auto-remove / branch-away), the
// Customize editor and granular appearance/tag/branch commands, the metric badge, remove,
// copy-path, and reveal-output.
function registerLifecycleCommands(
  context: vscode.ExtensionContext,
  store: ShortcutStore
): void {
  const { reg, regShortcut } = shortcutCommandRegistrar(context);

  // Pause / unpause a stored shortcut's automatic execution. Pausing suspends the
  // scheduler, chain triggers/emits, idle, and run-on-save for it while keeping the
  // schedule/triggers intact; a manual run still works. Two commands so the menu can
  // show "Pause" on an active shortcut and "Unpause" on a paused one (gated by the
  // pin*Paused contextValue). Each names the shortcut in its toast. setPinPaused no-ops on
  // an auto/recipe shortcut (recomputed, not stored), and the menu gates those out anyway.
  regShortcut("saropaWorkspace.pausePin", unlessShared(store, async (shortcut) => {
    const name = shortcutDisplayName(shortcut);
    await store.setShortcutPaused(shortcut, true);
    vscode.window.showInformationMessage(l10n("pause.paused", { name }));
  }));
  regShortcut("saropaWorkspace.unpausePin", unlessShared(store, async (shortcut) => {
    const name = shortcutDisplayName(shortcut);
    await store.setShortcutPaused(shortcut, false);
    vscode.window.showInformationMessage(l10n("pause.unpaused", { name }));
  }));

  // Expiring / ephemeral shortcuts (WOW #9): set a self-removal condition on a stored
  // shortcut (a wall-clock instant or leaving the current git branch) and clear it. Only
  // shortcuts the user explicitly sets an expiry on ever auto-remove; the expiry engine (wired in
  // activate) sweeps them and offers Undo.
  regShortcut("saropaWorkspace.pinUntil", unlessShared(store, (shortcut) => shortcutUntil(store, shortcut)));
  regShortcut("saropaWorkspace.pinUntilBranchChange", unlessShared(store, (shortcut) => shortcutUntilBranchChange(store, shortcut)));
  regShortcut("saropaWorkspace.clearPinExpiry", unlessShared(store, (shortcut) => clearShortcutExpiry(store, shortcut)));

  // Unified Customize editor (webview form): name, icon, color, and tags on one screen,
  // with real color swatches and the full searchable codicon set. The granular commands
  // (Set Icon & Color, Rename, Tag) stay registered for keyboard-only edits.
  regShortcut("saropaWorkspace.customizeShortcut", unlessShared(store, (shortcut) =>
    CustomizePanel.show(context, store, shortcut)
  ));
  regShortcut("saropaWorkspace.configureAppearance", unlessShared(store, (shortcut) => configureAppearance(store, shortcut)));

  // Assign mode tags to a shortcut (WOW #17); the tag picker drives the Shortcuts-view mode
  // filter (saropaWorkspace.pickMode).
  regShortcut("saropaWorkspace.tagPin", unlessShared(store, (shortcut) => tagShortcut(store, shortcut)));

  // Link a shortcut to the current git branch (or clear the link) — WOW #3. A linked shortcut
  // shows in the tree only while the owning folder is on that branch; switching
  // branches re-filters the view live. A single toggle since the row chip shows the
  // current state.
  regShortcut("saropaWorkspace.toggleBranchLink", unlessShared(store, (shortcut) => toggleBranchLink(store, shortcut)));

  // Live metric badge (#24): give a file shortcut a size / line-count / last-modified
  // badge that updates as the file changes, with an optional size threshold that
  // warns + toasts when the file grows past it.
  regShortcut("saropaWorkspace.setMetric", unlessShared(store, (shortcut) => setMetric(store, shortcut)));

  regShortcut("saropaWorkspace.unpin", unlessShared(store, async (shortcut) => {
    const name = shortcutDisplayName(shortcut);
    // The run-status badge, watch-cooldown, and repeat-invocation-guard maps are
    // cleared centrally by the store's onDidRemoveShortcut subscriber (extension.ts),
    // fired by removeShortcut itself — no per-call-site cleanup needed (BUG-011
    // follow-up). promptMemory and runOutputs are NOT wired to that event (they are
    // per-command-module stores, not exec-layer registries), so they still clean up
    // here explicitly.
    // Refused (closed folder): the shortcut is still there, so keep what it remembers.
    if (!(await store.removeShortcut(shortcut))) {
      return;
    }
    // Drop any remembered run-parameter values for the gone shortcut so they do not
    // accumulate in workspace state.
    void promptMemory.forget(shortcut.id);
    // Drop any captured run outputs so they do not linger for a reused id.
    runOutputs.clear(shortcut.id);
    vscode.window.showInformationMessage(l10n("pin.removed", { name }));
  }));

  // Copy a tree node's full path to the clipboard. Available on every file-backed
  // row across both views (file shortcuts, recipes, and the Project Files list); a
  // non-file recipe copies its action target. Nodes with nothing to copy (scope
  // roots, group folders) are no-ops — the menu is gated to file-backed items. Uses
  // pathToCopy on the raw argument (not a Shortcut), so it stays a plain reg.
  reg("saropaWorkspace.copyPath", async (arg: unknown) => {
    const value = pathToCopy(store, arg);
    if (!value) {
      return;
    }
    await vscode.env.clipboard.writeText(value);
    vscode.window.showInformationMessage(l10n("path.copied", { path: value }));
  });

  // Reveal the shared output channel (background-run output, scheduled-run log,
  // and the "Show Output" target from a failed-run toast).
  reg("saropaWorkspace.showOutput", () => getOutputChannel().show(true));
}
