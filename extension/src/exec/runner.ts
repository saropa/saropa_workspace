import * as vscode from "vscode";
import { Shortcut } from "../model/shortcut";
import { telemetry, RunSource } from "./telemetry";
import { playCue } from "./soundCue";
import { shortcutEvents } from "./shortcutEvents";
import {
  hasInteractiveTokens,
  resolveInteractiveTokens,
  cloneWithResolvedTokens,
} from "./promptTokens";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { l10n } from "../i18n/l10n";
import { planRun } from "./runPlanning";
import { getOutputChannel, runInTerminal } from "./terminalRunner";
import { runInExternal } from "./externalLauncher";
import { runInBackground } from "./backgroundRunner";
import { recordUse } from "./runUse";

// Builds and launches the command for a file shortcut, routing to the resolved location
// (integrated terminal / background channel / external OS window). The per-location
// launchers, the run planning + single-instance guard, the non-file action handlers,
// and the shared output channel each live in their own sibling module:
//   - runPlanning      planRun / isRunnable / runBlockReason (pure assembly + guard)
//   - terminalRunner   getOutputChannel (shared singleton) / runInTerminal (fresh terminal per run)
//   - externalLauncher runInExternal (per-platform new OS window)
//   - backgroundRunner runInBackground (child + settle + completion handling)
//   - actionRunner     runAction (url/command/shell/macro/routine) + expandRecipeTokens
//
// Re-exported here so every existing importer keeps reaching these from "./runner".
export {
  isRunnable,
  planRun,
  RunPlan,
  runBlockReason,
  blockReasonLabel,
  RunBlockReason,
} from "./runPlanning";
export { getOutputChannel } from "./terminalRunner";
export {
  runAction,
  runShellAction,
  setRoutineHooks,
  RoutineHooks,
  expandRecipeTokens,
  reportRelativePath,
} from "./actionRunner";

/**
 * Per-run options for runShortcut, carried as one object so the signature does not
 * grow a parameter per concern.
 */
export interface RunShortcutOptions {
  // Run-specific token values merged over the standard file tokens (a dropped file's
  // path, a library script's project folder).
  readonly extraTokens?: Record<string, string>;
  // True when the user started this run, so a successful run counts toward the rating
  // prompt. Defaults to false here: the scheduler and other unattended callers reach
  // runShortcut directly and must never count.
  readonly countUse?: boolean;
}

/** The inputs of one run that the location-specific launchers need. */
interface RunDispatch {
  readonly shortcut: Shortcut;
  readonly effectiveShortcut: Shortcut;
  readonly uri: vscode.Uri;
  readonly source: RunSource;
  readonly options: RunShortcutOptions;
}

/**
 * Hands the plan to the launcher for its location (terminal, external window or
 * background process) and fires the chain event for runs whose exit is untracked.
 */
async function dispatchPlan(
  plan: ReturnType<typeof planRun>,
  run: RunDispatch
): Promise<void> {
  const { shortcut, effectiveShortcut, uri, source, options } = run;
  const countUse = options.countUse === true;
  switch (plan.location) {
    case "terminal":
      // A fresh terminal every run, so a shortcut launched while an earlier one
      // is still busy never has its command land in that busy terminal.
      runInTerminal(plan.commandLine, plan.cwd, plan.env, plan.name);
      // Terminal runs have no tracked exit, so chaining keys off dispatch: the
      // dependent fires as soon as the command is sent. Background fires its real
      // outcome from settle() instead (so it is excluded here).
      shortcutEvents.fireComplete(shortcut.id, "dispatched");
      // The exit is not tracked, so a user's terminal run counts once it is sent.
      if (countUse) {
        recordUse();
      }
      break;
    case "external": {
      const launched = await runInExternal(plan.commandLine, plan.cwd, plan.env, plan.elevated, plan.name);
      // External windows are fire-and-forget too: chain off the dispatch.
      shortcutEvents.fireComplete(shortcut.id, "dispatched");
      // runInExternal reports a launch failure by returning false instead of
      // throwing, so only a window that was actually requested counts.
      if (countUse && launched) {
        recordUse();
      }
      break;
    }
    case "background":
      await runInBackground(
        plan.commandLine,
        plan.cwd,
        plan.env,
        plan.name,
        shortcut.id,
        plan.extractResult,
        effectiveShortcut.exec?.sound,
        // Re-run from the original shortcut (not effectiveShortcut) so a kill+retry re-resolves
        // any interactive ${prompt:}/${pick:} tokens, matching a fresh manual run. The
        // options carry the use flag too, so a retry of a user run still counts.
        () => void runShortcut(shortcut, uri, source, options),
        // Cross-process lock held for this run's lifetime when the shortcut opts in.
        shortcut.lockName,
        // A background run counts only when it exits successfully (recordRunEnd).
        countUse
      );
      break;
  }
}

// `source` distinguishes a user-triggered run ("manual", the default) from an
// unattended scheduled fire ("scheduled", passed by the Scheduler) for the local
// run telemetry that feeds the Recent group and the palette's recents. Whether the
// run counts toward the rating prompt is the separate `options.countUse` flag.
export async function runShortcut(
  shortcut: Shortcut,
  uri: vscode.Uri,
  source: RunSource = "manual",
  options: RunShortcutOptions = {}
): Promise<void> {
  const name = shortcutDisplayName(shortcut);

  // Resolve interactive run-parameter tokens (${prompt:...} / ${pick:...}) before
  // assembly, so the run uses the values the user just entered. Canceling any
  // prompt aborts the run with nothing executed; the stored shortcut is untouched, as
  // the substitution applies only to this run.
  let effectiveShortcut = shortcut;
  if (hasInteractiveTokens(shortcut)) {
    const resolved = await resolveInteractiveTokens(shortcut);
    if (resolved === undefined) {
      getOutputChannel().appendLine(
        l10n("run.canceledPrompt", { time: new Date().toLocaleString(), name })
      );
      vscode.window.showInformationMessage(l10n("run.canceledPromptToast", { name }));
      return;
    }
    effectiveShortcut = cloneWithResolvedTokens(shortcut, resolved);
  }

  const plan = planRun(effectiveShortcut, uri, options.extraTokens);

  // Note unrecognized $tokens once so they are visibly left literal rather than
  // silently dropped (acceptance 2.4).
  if (plan.unknownTokens.length > 0) {
    getOutputChannel().appendLine(
      l10n("run.unknownTokens", {
        tokens: plan.unknownTokens.map((t) => `$${t}`).join(", "),
      })
    );
  }

  // Record the run for the Recent group and the palette's recents (after the
  // cancel checks above, so an aborted interactive prompt does not count as a run).
  void telemetry.record(shortcut.id, source);

  // External runs emit their own location-specific toast from runInExternal, so
  // the generic "Running…" toast is skipped to avoid a double notification.
  // The showRunToasts setting lets power users suppress start toasts entirely.
  const showToasts = vscode.workspace
    .getConfiguration("saropaWorkspace")
    .get<boolean>("showRunToasts", true);
  if (showToasts && plan.location !== "external") {
    vscode.window.showInformationMessage(l10n("run.starting", { name: plan.name }));
  }

  // Audio start cue (#64), honoring the shortcut's per-shortcut override. Fires for every
  // location; terminal/external runs get no finish cue because VS Code cannot track
  // their exit, so the start cue is their only audio acknowledgment.
  playCue("start", effectiveShortcut.exec?.sound);

  await dispatchPlan(plan, { shortcut, effectiveShortcut, uri, source, options });
}
