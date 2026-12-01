import * as vscode from "vscode";
import { Shortcut } from "../model/shortcut";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { ShortcutStore } from "../model/shortcutStore";
import { getOutputChannel } from "./runner";
import { RunResult, runStatusRegistry } from "./runStatus";
import { processRegistry } from "./processRegistry";
import { shortcutEvents } from "./shortcutEvents";
import { actionFailedSince } from "./routineRunner";
import { failedRunMessage, scheduleErrors } from "./scheduleErrors";
import { runKey } from "../model/heldRunTimes";
import { takeLastReport } from "./lastReport";
import { firstWorkspacePath } from "./actionRunner";
import { surfaceRunResult } from "../views/scheduleFeedback";
import { l10n } from "../i18n/l10n";
import * as path from "path";

// Recording the result of a scheduled fire. Split from scheduler.ts, which keeps the timers.

// How a scheduled fire ended: started, or why it could not start. `busy` marks a fire that
// only collided with a run already in progress, which is not a failure of the job.
export type FireResult = { started: true } | { started: false; reason: string; busy?: boolean };

// One entry per id: the copy whose schedule fires. A shared id (a hand-copied project file)
// has several, and the timers, the fire and the startup passes must all pick the same one,
// or one slot runs once per copy.
export function scheduledCopies(store: ShortcutStore): Shortcut[] {
  const byId = new Map<string, Shortcut>();
  for (const shortcut of [...store.getProjectShortcuts(), ...store.getGlobalShortcuts()]) {
    if (!shortcut.paused && shortcut.schedule?.enabled && !byId.has(shortcut.id)) {
      byId.set(shortcut.id, shortcut);
    }
  }
  return [...byId.values()];
}

// Names the copy a scheduled-run error belongs to. Keyed by the owning folder even when it
// has since been closed, so a run that outlives its folder files under the same key.
export function scheduleKey(store: ShortcutStore, shortcut: Shortcut): string {
  return runKey(shortcut.scope, store.homeUri(shortcut), shortcut.id);
}

// Run a scheduled fire and record its result. Wraps the run in try/catch so a
// thrown run (the non-routine paths do not catch internally) cannot become an
// unhandled rejection: on error it logs, persists a failure outcome, still advances
// lastRun so the schedule re-arms rather than tight-looping, and surfaces a failure
// toast. On success it hands off to recordFireResult.
export async function runAndRecord(
  store: ShortcutStore,
  shortcut: Shortcut,
  name: string,
  run: () => Promise<void>
): Promise<FireResult> {
  const startedAt = Date.now();
  // A run with no tracked exit announces only that it was dispatched; a canceled or
  // never-started one announces nothing.
  let dispatched = false;
  const completion = shortcutEvents.onDidComplete((done) => {
    dispatched ||= done.pinId === shortcut.id && done.outcome === "dispatched";
  });
  try {
    await run();
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    getOutputChannel().appendLine(
      l10n("schedule.runFailed", { time: new Date().toLocaleString(), name, error })
    );
    // Recorded before the save, whose repaint then shows it (and which may itself throw).
    scheduleErrors.record(scheduleKey(store, shortcut), plainReason(error));
    await store.updateShortcutScheduleLastRun(shortcut, Date.now(), {
      outcome: "failure",
      reportRelPath: undefined,
    });
    void surfaceRunResult(name, "failure");
    return { started: false, reason: plainReason(error) };
  } finally {
    completion.dispose();
  }
  // A failed command or macro still reports a dispatch, so its noted failure outranks it.
  const sent = dispatched && !actionFailedSince(shortcut.id, startedAt);
  await recordFireResult(store, shortcut, name, { startedAt, dispatched: sent });
  return { started: true };
}

// A fire that threw instead of returning a result (its run time could not be saved):
// logged, shown by name, and turned into a result so the caller can carry on.
export function reportFireError(store: ShortcutStore, shortcut: Shortcut, err: unknown): FireResult {
  const error = err instanceof Error ? err.message : String(err);
  const name = scheduleName(shortcut);
  const values = { time: new Date().toLocaleString(), name, error };
  getOutputChannel().appendLine(l10n("schedule.runFailed", values));
  void vscode.window.showErrorMessage(l10n("schedule.fireError", { name, error }));
  scheduleErrors.record(scheduleKey(store, shortcut), plainReason(error));
  return { started: false, reason: plainReason(error) };
}

// Persist a completed scheduled fire's outcome + report, then surface it. Reads the
// fresh tracked result (guarded on endedAt >= startedAt so a stale prior result is
// not mistaken for this run's — the freshness check the routine engine uses) and the
// report the run wrote (takeLastReport). Report-producing paths (routines, report
// recipes) complete synchronously before their run() resolves, so the result is
// available here; a background file run completes asynchronously and surfaces its own
// completion toast, so here it only advances lastRun (its session outcome still shows
// in the Schedule screen). The toast is shown ONLY when a report exists — its purpose
// is the Open report action, and a report-less run already surfaced itself.
async function recordFireResult(
  store: ShortcutStore,
  shortcut: Shortcut,
  name: string,
  fire: { startedAt: number; dispatched: boolean }
): Promise<void> {
  const { startedAt } = fire;
  const result = runStatusRegistry.get(shortcut.id);
  const fresh = result && result.endedAt >= startedAt ? result : undefined;
  // takeLastReport clears the entry so a later report-less run cannot re-link it.
  // Pairing it with `fresh` is safe because every path that produces a synchronous
  // fresh outcome (runShellToReport, writeRoutineSummary) co-writes its own report
  // in the same block, overwriting any stale entry before this read; and the single-
  // instance guard (runBlockReason) prevents an overlapping run of this shortcut from
  // interleaving a different report. So a fresh outcome is always paired with its own
  // report, never a stale one.
  const reportAbs = takeLastReport(shortcut.id);
  const reportRel = reportAbs ? toWorkspaceRelative(reportAbs) : undefined;
  // Before the save, so its repaint shows the settled hover.
  noteOutcome(scheduleKey(store, shortcut), shortcut.id, fire, fresh);
  await store.updateShortcutScheduleLastRun(
    shortcut,
    Date.now(),
    fresh ? { outcome: fresh.outcome, reportRelPath: reportRel } : undefined
  );
  if (fresh && reportAbs) {
    void surfaceRunResult(name, fresh.outcome, reportAbs);
  }
}

// Settles the hover's error line. It is cleared only on a known success, or on a dispatch
// (a terminal or external run never reports more than that). Anything else, such as a
// failed command or a report that could not be written, leaves the earlier error.
function noteOutcome(
  key: string,
  pinId: string,
  fire: { startedAt: number; dispatched: boolean },
  result: RunResult | undefined
): void {
  if (result?.outcome === "failure") {
    scheduleErrors.record(key, failedRunMessage(result.exitCode));
  } else if (!result && processRegistry.isRunning(pinId)) {
    scheduleErrors.watch(key, pinId, fire.startedAt);
  } else if (result || fire.dispatched) {
    scheduleErrors.clear(key);
  }
}

// A start failure as one short line for the board: file paths shrink to the file name.
function plainReason(message: string): string {
  const short = message.split("\n")[0].replace(/(?:[A-Za-z]:)?[\\/](?:[^\s'"\\/]+[\\/])+([^\s'"\\/]+)/g, "$1").trim();
  return short.length > 0 ? short.slice(0, 120) : l10n("schedule.reason.unknown");
}

// Display name for a scheduled shortcut, matching the scheduler's log lines and the
// status bar. Single source so the fire log, the missed-run offer, and the result
// toast all name the item the same way.
export function scheduleName(shortcut: Shortcut): string {
  return shortcutDisplayName(shortcut);
}

// Workspace-root-relative form (forward slashes) of an absolute report path, for
// durable storage on the schedule (survives clone/move like a project shortcut path).
// Falls back to the absolute path when no workspace root resolves — validateReportPath
// then simply refuses to open anything outside reports/.
function toWorkspaceRelative(absPath: string): string {
  const root = firstWorkspacePath();
  if (!root) {
    return absPath;
  }
  return path.relative(root, absPath).split(path.sep).join("/");
}
