import type * as vscode from "vscode";
import {
  Shortcut,
  ShortcutExecConfig,
  ShortcutMetric,
  ShortcutSchedule,
  ShortcutTrigger,
  SystemEventName,
} from "./shortcut";
import { ShortcutStoreMutationCore } from "./shortcutStoreMutationCore";

// Field-update layer: the per-field updateShortcut* / setShortcut* toggles, each a
// thin mutateShortcut call. Split out of shortcutStoreMutation.ts (which now holds
// only restore/promote-recipe, via ShortcutStoreRestore) purely to keep that file
// under the project's line-count cap.
export abstract class ShortcutStoreFieldUpdates extends ShortcutStoreMutationCore {
  // Write a stored path string exactly as given. Only for putting back a string this
  // same shortcut held (Undo): updateShortcutPath would re-derive it from a URI, which
  // loses forms such as "./x" or "file://" and refuses a nested workspace folder.
  async restoreShortcutPath(shortcut: Shortcut, storedPath: string): Promise<boolean> {
    return this.mutateShortcut(shortcut, (target) => {
      target.path = storedPath;
    });
  }

  // The path as persisted right now, bypassing the cache, which is stale when a
  // refresh failed after a write. `folder` is a project shortcut's owner, taken before
  // the write since a failed refresh can leave the owner map empty.
  async readStoredPath(
    shortcut: Shortcut,
    folder: vscode.WorkspaceFolder | undefined
  ): Promise<string | undefined> {
    if (shortcut.scope === "global") {
      return this.readGlobalShortcuts().find((p) => p.id === shortcut.id)?.path;
    }
    if (!folder) {
      return undefined;
    }
    const file = await this.readProjectFile(folder);
    return file.pins.find((p) => p.id === shortcut.id)?.path;
  }

  // Persist a shortcut's run configuration. Passing undefined clears it (the shortcut
  // reverts to interpreter-default behavior).
  async updateShortcutExec(
    shortcut: Shortcut,
    exec: ShortcutExecConfig | undefined
  ): Promise<void> {
    await this.mutateShortcut(shortcut, (target) => {
      target.exec = exec;
    });
  }

  // Persist a shortcut's schedule. Passing undefined clears it (the scheduler then
  // arms no timer for the shortcut).
  async updateShortcutSchedule(
    shortcut: Shortcut,
    schedule: ShortcutSchedule | undefined
  ): Promise<void> {
    await this.mutateShortcut(shortcut, (target) => {
      target.schedule = schedule;
    });
  }

  // Persist a shortcut's auto-run triggers and emitted system events (recipe
  // chaining). An empty array collapses to undefined so a shortcut with no links
  // reads as "manual / schedule only" rather than carrying inert arrays.
  async updateShortcutTriggers(
    shortcut: Shortcut,
    triggers: ShortcutTrigger[] | undefined,
    emits: SystemEventName[] | undefined
  ): Promise<void> {
    await this.mutateShortcut(shortcut, (target) => {
      target.triggers = triggers && triggers.length > 0 ? triggers : undefined;
      target.emits = emits && emits.length > 0 ? emits : undefined;
    });
  }

  // Persist a shortcut's tree-icon and color overrides. Passing undefined for either
  // clears it (the shortcut reverts to the file-type default glyph / no tint).
  async updateShortcutAppearance(
    shortcut: Shortcut,
    icon: string | undefined,
    color: string | undefined
  ): Promise<void> {
    await this.mutateShortcut(shortcut, (target) => {
      target.icon = icon;
      target.color = color;
    });
  }

  // Persist a shortcut's paused flag. Pausing suspends every unattended runner for
  // the shortcut (scheduler, chain triggers/emits, idle, run-on-save) while keeping
  // its schedule/triggers intact; a manual run still works. Cleared (dropped) on
  // unpause so an active shortcut carries no stale flag. Routed through
  // mutateShortcut, so it no-ops on an auto/recipe shortcut (recomputed, not stored)
  // — the command gates those out up front. The store fires onDidChange, which re-
  // arms the scheduler (a paused shortcut then gets no timer) and re-syncs the idle
  // thresholds.
  async setShortcutPaused(shortcut: Shortcut, paused: boolean): Promise<void> {
    await this.mutateShortcut(shortcut, (target) => {
      target.paused = paused ? true : undefined;
    });
  }

  // Persist a shortcut's single-instance settings. allowConcurrent true opts the
  // shortcut out of the run guard (overlapping runs allowed); false/cleared restores
  // the default block. lockName names the optional cross-process lock; a blank name
  // clears it. Both collapse to undefined when off so a default shortcut carries no
  // inert fields (round-trip parity). Routed through mutateShortcut, so it no-ops on
  // an auto/recipe shortcut.
  async setShortcutConcurrency(
    shortcut: Shortcut,
    allowConcurrent: boolean,
    lockName: string | undefined
  ): Promise<void> {
    const cleaned = lockName && lockName.trim().length > 0 ? lockName.trim() : undefined;
    await this.mutateShortcut(shortcut, (target) => {
      target.allowConcurrent = allowConcurrent ? true : undefined;
      target.lockName = cleaned;
    });
  }

  // Persist a file shortcut's tail-follow flag (WOW #5). Passing false clears it so
  // the shortcut opens normally again. Stored as a plain shortcut field, so it round-
  // trips like any other; the open path reads it to decide whether to auto-scroll the
  // log.
  async setShortcutTail(shortcut: Shortcut, follow: boolean): Promise<void> {
    await this.mutateShortcut(shortcut, (target) => {
      // Drop the field entirely when off, so an unfollowed shortcut carries no stale
      // flag.
      target.tailFollow = follow ? true : undefined;
    });
  }

  // Persist a shortcut's cross-file watch globs (#25). Empties/whitespace are trimmed
  // out; an empty result clears the field (and the now-bare exec object is left as-is
  // — other exec settings may still live on it) so an un-linked shortcut carries no
  // stale watch list. Lives on exec beside runOnSave so the one save listener reads
  // both. Routed through mutateShortcut, so it no-ops on an auto/recipe shortcut
  // (recomputed, not stored) — the linking command gates those out before calling.
  async setShortcutWatchGlobs(shortcut: Shortcut, globs: string[]): Promise<void> {
    const cleaned = globs.map((g) => g.trim()).filter((g) => g.length > 0);
    await this.mutateShortcut(shortcut, (target) => {
      if (cleaned.length > 0) {
        target.exec = { ...(target.exec ?? {}), runOnSaveGlobs: cleaned };
      } else if (target.exec) {
        target.exec.runOnSaveGlobs = undefined;
      }
    });
  }

  // Persist a file shortcut's masked / vault flag (WOW #26 — the screen-share guard).
  // On masks the shortcut (generic label + lock glyph in the tree, real path hidden
  // from the row and hover, and a reveal confirm before the file opens); off restores
  // the normal shortcut. Dropped (set undefined) when off so an unmasked shortcut
  // carries no stale flag — round-trip parity. Routed through mutateShortcut, so it
  // no-ops on an auto/recipe shortcut (recomputed, not stored) — the toggle command
  // gates those out up front.
  async setMasked(shortcut: Shortcut, masked: boolean): Promise<void> {
    await this.mutateShortcut(shortcut, (target) => {
      target.masked = masked ? true : undefined;
    });
  }

  // Persist a file shortcut's live-metric badge (#24). Passing undefined clears it
  // (the metric engine then disposes that shortcut's file watcher on the next
  // reconcile). Routed through mutateShortcut, so it no-ops on an auto-shortcut
  // (recomputed, not stored) — the setMetric command gates those out up front.
  async setShortcutMetric(shortcut: Shortcut, metric: ShortcutMetric | undefined): Promise<void> {
    await this.mutateShortcut(shortcut, (target) => {
      target.metric = metric;
    });
  }

  // Persist a shortcut's expiry (WOW #9). An empty/all-undefined condition
  // collapses to undefined so a cleared shortcut carries no inert object and reads as
  // "never expires". Routed through mutateShortcut, so it no-ops on an auto-shortcut
  // (which is recomputed, not stored) — the configure command gates those out up front.
  async setShortcutExpiry(
    shortcut: Shortcut,
    expires: { at?: number; onBranchAway?: string } | undefined
  ): Promise<void> {
    const meaningful =
      expires && (expires.at !== undefined || expires.onBranchAway !== undefined)
        ? expires
        : undefined;
    await this.mutateShortcut(shortcut, (target) => {
      target.expires = meaningful;
    });
  }

  // Persist a shortcut's classification tags (WOW #17). Lowercased, trimmed, blank-
  // stripped, and de-duplicated so the stored set is canonical; an empty result
  // collapses to undefined so an untagged shortcut carries no inert array. Routed
  // through mutateShortcut, so it no-ops on an auto/recipe shortcut (recomputed, not
  // stored) — the tag command gates those out up front.
  async setShortcutTags(shortcut: Shortcut, tags: string[]): Promise<void> {
    const cleaned = Array.from(
      new Set(tags.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0))
    );
    await this.mutateShortcut(shortcut, (target) => {
      target.tags = cleaned.length > 0 ? cleaned : undefined;
    });
  }

  // Persist a shortcut's branch link (WOW #3). A branch name scopes the shortcut to
  // that branch (shown only while the owning folder is on it); undefined clears the
  // link (shown on every branch). Routed through mutateShortcut, so it no-ops on an
  // auto/recipe shortcut (recomputed, not stored) — the toggle command gates those
  // out up front.
  async setShortcutBranch(shortcut: Shortcut, branch: string | undefined): Promise<void> {
    await this.mutateShortcut(shortcut, (target) => {
      target.branch = branch && branch.length > 0 ? branch : undefined;
    });
  }
}
