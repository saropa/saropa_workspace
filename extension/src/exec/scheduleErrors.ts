import * as vscode from "vscode";
import { runStatusRegistry } from "./runStatus";
import { l10n } from "../i18n/l10n";

// The last scheduled-run error per shortcut, shown in its hover. Kept in extension storage,
// never in the shortcuts file: it is about this machine, and a project file may be shared.

const STORAGE_KEY = "saropaWorkspace.scheduleErrors";

export interface ScheduleError {
  readonly message: string;
  readonly at: number;
}

/** The reason text for a run that finished and reported failure. */
export function failedRunMessage(exitCode: number | null): string {
  return exitCode === null
    ? l10n("schedule.error.failed")
    : l10n("schedule.error.exitCode", { code: exitCode });
}

class ScheduleErrors {
  private memento: vscode.Memento | undefined;
  // Used until init, and by tests that never call it.
  private local: Record<string, ScheduleError> = {};
  // Background runs still going, whose outcome arrives later.
  private readonly watching = new Map<string, vscode.Disposable>();
  private readonly _onDidChange = new vscode.EventEmitter<void>();

  // Fires when an error is recorded or cleared, so the tree can repaint its hovers.
  readonly onDidChange = this._onDidChange.event;

  init(memento: vscode.Memento): void {
    this.memento = memento;
  }

  // Read from storage each time, so a write never drops what is already there.
  private all(): Record<string, ScheduleError> {
    return this.memento?.get<Record<string, ScheduleError>>(STORAGE_KEY, {}) ?? this.local;
  }

  private save(next: Record<string, ScheduleError>): void {
    this.local = next;
    // Not awaited: a hover line must never hold up or fail a scheduled run.
    void this.memento?.update(STORAGE_KEY, next);
    this._onDidChange.fire();
  }

  private stopWatching(key: string): void {
    this.watching.get(key)?.dispose();
    this.watching.delete(key);
  }

  get(key: string): ScheduleError | undefined {
    return this.all()[key];
  }

  record(key: string, message: string): void {
    this.stopWatching(key);
    this.save({ ...this.all(), [key]: { message, at: Date.now() } });
  }

  clear(key: string): void {
    this.stopWatching(key);
    if (key in this.all()) {
      const { [key]: _cleared, ...rest } = this.all();
      this.save(rest);
    }
  }

  // Carries errors to the ids a shared-id repair (or its Undo) gave. All are copied before
  // any is dropped, since several copies can leave one old key; the newer error wins.
  move(moves: readonly { from: string; to: string; keepFrom: boolean }[]): void {
    const next = { ...this.all() };
    let changed = false;
    for (const { from, to } of moves) {
      const entry = next[from];
      if (entry && !(next[to] && next[to].at > entry.at)) {
        next[to] = entry;
        changed = true;
      }
    }
    for (const { from, keepFrom } of moves) {
      if (!keepFrom && from in next) {
        delete next[from];
        changed = true;
      }
    }
    if (changed) {
      this.save(next);
    }
  }

  // Settles the record when a still-running background run ends. The earlier error stays
  // until then: an unfinished run is not yet a successful one.
  watch(key: string, pinId: string, since: number): void {
    this.stopWatching(key);
    const listener = runStatusRegistry.onDidChange(() => {
      const result = runStatusRegistry.get(pinId);
      if (!result || result.endedAt < since) {
        return;
      }
      if (result.outcome === "failure") {
        this.record(key, failedRunMessage(result.exitCode));
      } else {
        this.clear(key);
      }
    });
    this.watching.set(key, listener);
  }
}

/** Module-level singleton: the scheduler records, the tree reads. */
export const scheduleErrors = new ScheduleErrors();
