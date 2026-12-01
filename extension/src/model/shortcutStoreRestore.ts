import * as vscode from "vscode";
import { Shortcut } from "./shortcut";
import { shortcutDisplayName } from "./shortcutDisplayName";
import { getOutputChannel } from "../exec/runner";
import { l10n } from "../i18n/l10n";
import { ShortcutStoreFieldUpdates } from "./shortcutStoreFieldUpdates";

// Restore (undo) layer: re-adding an expired shortcut, recording a scheduled
// fire's outcome, and the bulk "restore all removed auto-shortcuts / recipes"
// commands. Split out of shortcutStoreMutation.ts (which now holds only promote-
// recipe, via ShortcutStoreMutation) purely to keep that file under the project's
// line-count cap.
export abstract class ShortcutStoreRestore extends ShortcutStoreFieldUpdates {
  // Re-add a shortcut removed by the expiry sweep — the Undo path (WOW #9). The
  // expiry condition is dropped on the way back in, so an already-expired snapshot
  // is not swept away again the instant it returns (Undo clears the expiry). The id
  // is preserved so any reused per-shortcut state lines up. A global shortcut is
  // pushed back to globalState; a project shortcut is written to its captured owning
  // folder (passed in, since the projectShortcutFolder map no longer holds the removed
  // id), falling back to the first workspace folder. False when nothing was written.
  async restoreShortcut(snapshot: Shortcut, folder?: vscode.WorkspaceFolder): Promise<boolean> {
    const restored: Shortcut = { ...snapshot, expires: undefined };
    if (snapshot.scope === "global") {
      const shortcuts = this.readGlobalShortcuts();
      restored.order = shortcuts.length;
      shortcuts.push(restored);
      await this.writeGlobalShortcuts(shortcuts);
      await this.refresh();
      return true;
    }
    const owner = folder ?? vscode.workspace.workspaceFolders?.[0];
    if (!owner) {
      return false;
    }
    // The folder was captured at removal time and can have left the workspace since.
    const ownerUri = owner.uri.toString();
    if (!(vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.toString() === ownerUri)) {
      this.reportClosedFolder(shortcutDisplayName(snapshot), owner);
      return false;
    }
    await this.inTurn(async () => {
      const file = await this.readProjectFile(owner);
      restored.order = file.pins.length;
      file.pins.push(restored);
      await this.writeProjectFile(owner, file);
    });
    await this.refresh();
    return true;
  }

  // Record a scheduled fire: its epoch-ms time (for reopen de-duplication and
  // interval advancement, see nextOccurrence) and, when the fire produced a tracked
  // result, its outcome and the report it wrote (durable across reloads, unlike the
  // session-only runStatusRegistry — the Schedule screen reads these). `result` is
  // omitted for a bare time-stamp update (e.g. a skipped/missing fire that only
  // advances the schedule); when present, both fields are written even if undefined
  // so a fresh success clears a stale prior report path. No-op if the shortcut has
  // no schedule.
  async updateShortcutScheduleLastRun(
    shortcut: Shortcut,
    lastRun: number,
    result?: { outcome?: "success" | "failure"; reportRelPath?: string }
  ): Promise<void> {
    // The time goes on every target; the outcome and report only where `ran` is true,
    // since another copy's folder has no such report.
    const stamp = (target: Shortcut, ran: boolean): void => {
      if (!target.schedule) {
        return;
      }
      target.schedule.lastRun = lastRun;
      if (result && ran) {
        target.schedule.lastOutcome = result.outcome;
        target.schedule.lastReportPath = result.reportRelPath;
      }
    };
    // A running refresh pass is still rebuilding the lists and the owning-folder map,
    // and a lookup made now could drop the fire time without a trace.
    await this.settled();
    if (this.isSharedId(shortcut.id)) {
      await this.stampEveryCopy(shortcut, lastRun, stamp);
      return;
    }
    let saved = false;
    try {
      saved = await this.mutateShortcut(shortcut, (target) => stamp(target, true));
    } finally {
      // Runs for a thrown save as well as a refused one; a throw still reaches the caller.
      if (saved) {
        await this.releaseRun(shortcut);
      } else if (shortcut.schedule) {
        await this.holdRun(shortcut.scope, this.homeUri(shortcut), shortcut.id, lastRun);
        // Repaints and re-arms from the held time; the save's own error is what matters.
        await this.refresh().catch(() => undefined);
      }
    }
  }

  // The one write by id that a shared id does not refuse: a fire time saved to only one
  // copy can miss the copy the scheduler reads, which then runs the same slot again.
  // Every scheduled copy is stamped. One unwritable file is logged and does not stop the
  // others; only a failure on the source's own store is thrown, after the rest are saved.
  private async stampEveryCopy(
    source: Shortcut,
    lastRun: number,
    stamp: (target: Shortcut, ran: boolean) => void
  ): Promise<void> {
    const home = source.scope === "project" ? this.folderOf(source)?.uri.toString() : undefined;
    const matches = (list: Shortcut[]): Shortcut[] =>
      list.filter((p) => p.id === source.id && p.schedule);
    // Set only when the copy that ran could not be saved: the caller has to hear of that.
    let sourceFailure: { err: unknown } | undefined;
    const failed = (where: string, err: unknown, isSource: boolean): void => {
      const error = err instanceof Error ? err.message : String(err);
      const name = shortcutDisplayName(source);
      const values = { time: new Date().toLocaleString(), name, where, error };
      getOutputChannel().appendLine(l10n("schedule.stampFailed", values));
      if (isSource) {
        sourceFailure = { err };
      }
    };
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const isHome = folder.uri.toString() === home;
      try {
        await this.inTurn(async () => {
          const file = await this.readProjectFile(folder);
          const targets = matches(file.pins);
          if (targets.length > 0) {
            targets.forEach((t) => stamp(t, isHome));
            await this.writeProjectFile(folder, file);
          }
        });
      } catch (err) {
        failed(folder.name, err, isHome);
        await this.holdRun("project", folder.uri.toString(), source.id, lastRun);
      }
    }
    // The copy that ran sits in a folder no longer open, so the loop above never met it.
    if (source.scope === "project" && !this.folderOf(source)) {
      await this.holdRun("project", this.homeUri(source), source.id, lastRun);
    }
    const isGlobal = source.scope === "global";
    try {
      const globals = this.readGlobalShortcuts();
      const targets = matches(globals);
      if (targets.length > 0) {
        targets.forEach((t) => stamp(t, isGlobal));
        await this.writeGlobalShortcuts(globals);
      }
    } catch (err) {
      failed(l10n("pin.sharedId.global"), err, isGlobal);
      await this.holdRun("global", undefined, source.id, lastRun);
    }
    await this.refresh();
    if (sourceFailure) {
      throw sourceFailure.err;
    }
  }

  // Re-add every removed auto-shortcut across all folders. Returns how many were
  // restored so the caller can report it.
  async restoreAutoShortcuts(): Promise<number> {
    let restored = 0;
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      await this.inTurn(async () => {
        const file = await this.readProjectFile(folder);
        if (file.removedAutoPins.length > 0) {
          restored += file.removedAutoPins.length;
          file.removedAutoPins = [];
          await this.writeProjectFile(folder, file);
        }
      });
    }
    if (restored > 0) {
      await this.refresh();
    }
    return restored;
  }

  async restoreRecipes(): Promise<number> {
    let restored = 0;
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      await this.inTurn(async () => {
        const file = await this.readProjectFile(folder);
        if (file.removedRecipes.length > 0) {
          restored += file.removedRecipes.length;
          file.removedRecipes = [];
          await this.writeProjectFile(folder, file);
        }
      });
    }
    if (restored > 0) {
      await this.refresh();
    }
    return restored;
  }
}
