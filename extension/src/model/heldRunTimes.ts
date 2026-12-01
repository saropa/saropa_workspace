import type * as vscode from "vscode";
import type { Shortcut, ShortcutScope } from "./shortcut";

// Run times that could not be saved to the shortcuts themselves. Without a second record,
// a window reload or a missed-run pass reads the old time and runs the same slot again.

const STORAGE_KEY = "saropaWorkspace.unsavedLastRuns";

/** Names one stored copy: an id alone is not enough while folders share it. */
export function runKey(scope: ShortcutScope, folderUri: string | undefined, id: string): string {
  return `${scope}|${scope === "project" ? folderUri ?? "" : ""}|${id}`;
}

/** The fallback record, kept in extension storage and in memory. */
export class HeldRunTimes {
  // Covers the rest of the session when extension storage cannot be written either.
  private readonly session = new Map<string, number>();

  constructor(private readonly memento: vscode.Memento) {}

  private stored(): Record<string, number> {
    return this.memento.get<Record<string, number>>(STORAGE_KEY) ?? {};
  }

  private get(key: string): number | undefined {
    const times = [this.session.get(key), this.stored()[key]].filter(
      (t): t is number => typeof t === "number"
    );
    return times.length > 0 ? Math.max(...times) : undefined;
  }

  async hold(key: string, at: number): Promise<void> {
    this.session.set(key, at);
    await this.memento.update(STORAGE_KEY, { ...this.stored(), [key]: at });
  }

  // Called after a good save; writes only when there is something to drop.
  async release(key: string): Promise<void> {
    this.session.delete(key);
    const stored = this.stored();
    if (key in stored) {
      const { [key]: _released, ...rest } = stored;
      await this.memento.update(STORAGE_KEY, rest);
    }
  }

  // Carries held times to the ids a shared-id repair (or its Undo) gave. All are copied
  // before any is released, since several copies can leave one old key.
  async move(moves: readonly { from: string; to: string; keepFrom: boolean }[]): Promise<void> {
    for (const { from, to } of moves) {
      const held = this.get(from);
      if (held !== undefined) {
        await this.hold(to, Math.max(held, this.get(to) ?? 0));
      }
    }
    for (const { from, keepFrom } of moves) {
      if (!keepFrom) {
        await this.release(from);
      }
    }
  }

  // Lays a newer held time over a shortcut just read, so every due check sees it. The
  // schedule object is replaced, not edited: a global one is shared with extension storage.
  apply(shortcut: Shortcut, key: string): void {
    // Only a scheduled shortcut has a due check, so nothing else reads storage.
    if (!shortcut.schedule) {
      return;
    }
    const held = this.get(key);
    if (held !== undefined && held > (shortcut.schedule.lastRun ?? 0)) {
      shortcut.schedule = { ...shortcut.schedule, lastRun: held };
    }
  }
}
