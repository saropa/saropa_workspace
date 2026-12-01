import * as vscode from "vscode";
import { Shortcut, shortcutKind, isAnnotationShortcut } from "../model/shortcut";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { RunResult } from "../exec/runStatus";
import type { ScheduleError } from "../exec/scheduleErrors";
import { ShortcutBadge } from "../exec/shortcutBadges";
import { MetricBadge } from "../exec/metricBadges";
import { RunSource } from "../exec/telemetry";
import { resolveShortcutRowIcon } from "./shortcutRowTokens";
import { buildShortcutRowDescription } from "./shortcutRowDescription";
import { buildShortcutContextValue, SHARED_ID_SUFFIX } from "./shortcutRowContext";
import { buildShortcutTooltipLines } from "./shortcutRowTooltip";
import { l10n } from "../i18n/l10n";
// Shared top-of-chain state priority (#53), also consumed by computeRowStateBadge
// in shortcutRowDescription.ts — see that module's doc comment for why the two
// channels (this a11y label, that visual badge) must never disagree.
import { pickHighestPriorityRowState } from "./shortcutRowStatePriority";

// The structural tree rows (Recent root, scope roots, group folders) live in
// pinTreeItems; re-exported here so the tree providers keep importing every tree
// node from one place.
export {
  RecentRootItem,
  ShortcutGroupItem,
  ShortcutFolderItem,
} from "./shortcutTreeItems";

// The divider glyph for a "separator" annotation row. A run of box-drawing dashes
// reads as a horizontal rule in the narrow sidebar (it truncates cleanly to the
// view width). Fixed here as the single source for the separator's appearance.
const SEPARATOR_LABEL = "─".repeat(40);

// Leading marker on the NAME of a shortcut the user has not yet opened or run
// ("untapped"): a per-row discovery cue for shortcuts added but never used. It leads
// the label (rendered in the full-strength foreground), NOT the description — a dot in
// the dimmed descriptionForeground color, next to an already-gray path, was too faint to
// spot. The row repaints the instant the shortcut is tapped (the provider listens to
// tappedShortcuts), so the dot disappears on first open/run.
const UNTAPPED_MARKER = "●";

// The untapped marker is a bare Unicode bullet: a screen reader announces it by its
// Unicode name ("black circle"), which conveys nothing (BUG-009). accessibilityInformation
// carries the real meaning ("not yet opened") instead, so sighted and AT users get the
// same fact through different channels — the glyph for one, the label for the other.
function buildAccessibilityLabel(params: {
  readonly name: string;
  readonly isRunning: boolean;
  readonly isStopping: boolean;
  readonly paused: boolean;
  readonly lockedBy: string | undefined;
  readonly missing: boolean;
  readonly untapped: boolean;
  readonly sharedId: boolean;
}): string {
  const { name, isRunning, isStopping, paused, lockedBy, missing, untapped, sharedId } = params;
  // The top four priorities (stopping > running > locked > paused) are resolved via
  // the shared pickHighestPriorityRowState (#53, #48) — the SAME ordered list
  // computeRowStateBadge in shortcutRowDescription.ts consumes — so the two channels
  // never disagree about which live state matters most. This is intentionally
  // duplicated logic-free: only the ORDER is shared; the values each side plugs in
  // (a badge string vs an a11y phrase) stay local. The tails diverge on purpose: the
  // badge shows schedule/last-run (visual info), while the a11y label surfaces
  // missing/untapped states that have no other spoken representation.
  const sharedState = pickHighestPriorityRowState({
    stopping: isStopping ? l10n("run.stoppingBadge") : undefined,
    running: isRunning ? l10n("run.treeBadge") : undefined,
    locked: lockedBy ? l10n("depends.treeBadge", { dep: lockedBy }) : undefined,
    paused: paused ? l10n("pause.treeBadge") : undefined,
  });
  const state = sharedState ?? (missing
    ? l10n("a11y.missingState")
    : untapped
      ? l10n("a11y.untappedState")
      : undefined);
  // Said alongside any state, not instead of it: it stays true while the row runs.
  const shared = sharedId ? l10n("pin.sharedId.rowBadge") : undefined;
  return [name, state, shared].filter((part) => part).join(", ");
}

/** Named options for constructing a {@link ShortcutTreeItem}. Only `shortcut`
 * is required; every other field defaults to the safe resting state. */
export interface ShortcutTreeItemOptions {
  readonly shortcut: Shortcut;
  readonly resolvedUri?: vscode.Uri;
  readonly isRunning?: boolean;
  readonly lastRun?: RunResult;
  readonly isStopping?: boolean;
  /** Tags this node as a Recent-group entry with when/how it last ran. */
  readonly recentInfo?: { at: number; source: RunSource; kind?: "run" | "opened" };
  /** True when the file shortcut's target no longer exists on disk. */
  readonly missing?: boolean;
  /** Lifetime run count (local telemetry). 0 when telemetry is disabled. */
  readonly runCount?: number;
  /** Display name of the unmet run prerequisite (WOW #13). */
  readonly lockedBy?: string;
  /** Lint severity / test tally from the last sweep (#26, #32). */
  readonly sweepBadge?: ShortcutBadge;
  /** The badge from the run before the current one, for the ▲/▼ trend delta. */
  readonly previousBadge?: ShortcutBadge;
  /** Live metric for a file shortcut (#24): size / line count / modified. */
  readonly metricBadge?: MetricBadge;
  /** True when the user has not yet opened or run this shortcut. */
  readonly untapped?: boolean;
  /** True when this manual pin's path matches an auto-pin pattern (the auto was suppressed). */
  readonly shadowsAuto?: boolean;
  /** Owning workspace folder name (multi-root only, project-scoped only). */
  readonly owningFolder?: string;
  /** Set when the stored id is shared: this row's position among the copies. */
  readonly sharedCopy?: number;
  /** Set when an auto or recipe id repeats across folders: this row's folder URI. */
  readonly idFolder?: string;
  /** The last scheduled run's error, shown in the hover. */
  readonly scheduleError?: ScheduleError;
}

// Tree node for a single shortcut. Selecting it fires the activate dispatcher, which
// decides open (single click) vs run (double click within the configured window).
export class ShortcutTreeItem extends vscode.TreeItem {
  readonly isRecent: boolean;
  readonly shortcut: Shortcut;

  constructor(opts: ShortcutTreeItemOptions) {
    const { shortcut, resolvedUri, recentInfo, untapped = false } = opts;
    const kind = shortcutKind(shortcut);
    const isFile = kind === "file";
    // Masked / vault shortcut (WOW #26): the row must reveal nothing about the target,
    // so it shows a generic localized label (never the filename/alias) and, below,
    // hides the path from the detail/hover and shows a lock glyph. Computed before
    // super() because the displayed label is the super() argument.
    const masked = shortcut.masked === true;
    const baseLabel = masked
      ? l10n("mask.label")
      : shortcutDisplayName(shortcut);
    // Lead the row name with the untapped dot so the marker sits in the full-strength
    // label color and is actually visible. Annotation rows overwrite this.label in their
    // early-return branch below, so a comment/separator never carries the dot even when
    // it is technically untapped.
    const displayLabel = untapped ? `${UNTAPPED_MARKER} ${baseLabel}` : baseLabel;
    super(displayLabel, vscode.TreeItemCollapsibleState.None);
    this.shortcut = shortcut;

    // Stable id (scope-qualified) so TreeView.reveal can match this node across
    // the tree being rebuilt — the status-bar "next scheduled run" reveals a shortcut
    // by constructing a fresh item with the same id.
    this.isRecent = recentInfo !== undefined;
    // A Recent entry uses a distinct id namespace so it never collides with the
    // same shortcut shown in its home scope (VS Code requires unique tree-item ids).
    this.id = this.isRecent
      ? `recent:${shortcut.scope}:${shortcut.id}`
      : `shortcut:${shortcut.scope}:${shortcut.id}`;
    // VS Code rejects a repeated tree-item id, so each copy of a shared id needs its own.
    if (!this.isRecent && opts.sharedCopy !== undefined) {
      this.id += `:copy${opts.sharedCopy}`;
    }
    // Same rule for an auto or recipe id repeated by same-named folders.
    if (!this.isRecent && opts.idFolder !== undefined) {
      this.id += `:${opts.idFolder}`;
    }
    // resourceUri drives the file-type icon/decorations; only meaningful for file
    // shortcuts. Non-file shortcuts (url/shell/command/macro) render from their own
    // glyph. A masked shortcut sets none: the file-type icon (and the decoration VS
    // Code derives from the path) would leak the target's extension/identity, the
    // opposite of the mask. Its lock glyph comes from resolveShortcutRowIcon instead.
    this.resourceUri = isFile && !masked ? resolvedUri : undefined;

    if (isAnnotationShortcut(shortcut)) {
      applyAnnotationLayout(this, shortcut, kind);
      if (opts.sharedCopy !== undefined) {
        markSharedAnnotation(this);
      }
      return;
    }

    applyShortcutRow(this, opts, { baseLabel, masked, isFile, kind });
  }
}

/** Values the constructor already derived and the row builders reuse. */
interface RowContext {
  readonly baseLabel: string;
  readonly masked: boolean;
  readonly isFile: boolean;
  readonly kind: ReturnType<typeof shortcutKind>;
}

/**
 * Fills in everything a normal (non-annotation) row shows: description,
 * context menu value, screen-reader label, hover text, icon and click command.
 * Split out of the constructor so each phase reads as one builder call.
 */
function applyShortcutRow(
  item: vscode.TreeItem,
  opts: ShortcutTreeItemOptions,
  ctx: RowContext
): void {
  const { shortcut, isRunning = false, isStopping = false } = opts;

  // Badge + description assembly (leading state badge, identity detail, live
  // metric); see shortcutRowDescription.ts for the phase's own reasoning.
  const { description, metricText } = buildRowDescription(opts, ctx);
  item.description = description;

  // contextValue gates the menus; see shortcutRowContext.ts for the exact suffix
  // rules each menu clause depends on.
  const sharedId = opts.sharedCopy !== undefined;
  item.contextValue =
    buildShortcutContextValue(shortcut, isRunning, isStopping) + (sharedId ? SHARED_ID_SUFFIX : "");

  // BUG-009: without accessibilityInformation a screen reader gets only the raw
  // label, so live state (running/stopping/locked/paused) and the untapped/missing
  // facts that sighted users read from the icon and badge are invisible to AT
  // users. role is left unset — VS Code's default "treeitem" role already fits;
  // only the separator row (below) needs an explicit role override.
  item.accessibilityInformation = {
    label: buildAccessibilityLabel({
      name: ctx.baseLabel,
      isRunning,
      isStopping,
      paused: Boolean(shortcut.paused),
      lockedBy: opts.lockedBy,
      missing: opts.missing ?? false,
      untapped: opts.untapped ?? false,
      sharedId,
    }),
  };

  item.tooltip = buildRowTooltip(opts, ctx, metricText);
  item.iconPath = buildRowIcon(opts, ctx);

  // Single command for click; the dispatcher reads timing to choose open/run.
  item.command = {
    command: "saropaWorkspace.activatePin",
    title: "Activate",
    arguments: [shortcut],
  };
}

/** Description text (state badge, identity detail, live metric) for a normal row. */
function buildRowDescription(
  opts: ShortcutTreeItemOptions,
  ctx: RowContext
): ReturnType<typeof buildShortcutRowDescription> {
  return buildShortcutRowDescription({
    shortcut: opts.shortcut,
    masked: ctx.masked,
    isFile: ctx.isFile,
    isRunning: opts.isRunning ?? false,
    isStopping: opts.isStopping ?? false,
    lastRun: opts.lastRun,
    lockedBy: opts.lockedBy,
    sweepBadge: opts.sweepBadge,
    previousBadge: opts.previousBadge,
    metricBadge: opts.metricBadge,
    recentInfo: opts.recentInfo,
    owningFolder: opts.owningFolder,
    sharedId: opts.sharedCopy !== undefined,
  });
}

/**
 * Hover text: target, live state, notices, last run, sweep/metric summaries and
 * the gesture footer; see shortcutRowTooltip.ts for the phase's own reasoning.
 */
function buildRowTooltip(
  opts: ShortcutTreeItemOptions,
  ctx: RowContext,
  metricText: string | undefined
): string {
  return buildShortcutTooltipLines({
    shortcut: opts.shortcut,
    masked: ctx.masked,
    isFile: ctx.isFile,
    resolvedUri: opts.resolvedUri,
    isRunning: opts.isRunning ?? false,
    isStopping: opts.isStopping ?? false,
    missing: opts.missing ?? false,
    lockedBy: opts.lockedBy,
    lastRun: opts.lastRun,
    sweepBadge: opts.sweepBadge,
    previousBadge: opts.previousBadge,
    runCount: opts.runCount ?? 0,
    metricBadge: opts.metricBadge,
    metricText,
    untapped: opts.untapped ?? false,
    customColor: opts.shortcut.color,
    shadowsAuto: opts.shadowsAuto ?? false,
    owningFolder: opts.owningFolder,
    sharedId: opts.sharedCopy !== undefined,
    scheduleError: opts.scheduleError,
  }).join("\n");
}

/**
 * Row glyph + tint: the priority chain and every codicon/color token live in
 * the shared token map (UI plan, Phase 4), so the visual language is consistent
 * and learnable. This only states the inputs; the resolver owns which state
 * wins and what it looks like.
 */
function buildRowIcon(
  opts: ShortcutTreeItemOptions,
  ctx: RowContext
): ReturnType<typeof resolveShortcutRowIcon> {
  const { shortcut } = opts;
  const basename = shortcut.path.split("/").pop() ?? shortcut.path;
  return resolveShortcutRowIcon({
    isRunning: opts.isRunning ?? false,
    isStopping: opts.isStopping ?? false,
    isFile: ctx.isFile,
    hasResolvedUri: opts.resolvedUri !== undefined,
    missing: opts.missing ?? false,
    locked: Boolean(opts.lockedBy),
    masked: ctx.masked,
    paused: Boolean(shortcut.paused),
    metricOver: Boolean(opts.metricBadge?.over),
    lastRunOutcome: opts.lastRun?.outcome,
    customIcon: shortcut.icon,
    customColor: shortcut.color,
    hasExpiry: Boolean(shortcut.expires),
    isAuto: Boolean(shortcut.isAuto),
    shadowsAuto: opts.shadowsAuto ?? false,
    kind: ctx.kind,
    fileName: ctx.isFile ? basename : undefined,
    sharedId: opts.sharedCopy !== undefined,
  });
}

// The same menu value, wording and warning as a normal row, for a comment or separator.
function markSharedAnnotation(item: vscode.TreeItem): void {
  item.contextValue += SHARED_ID_SUFFIX;
  item.description = l10n("pin.sharedId.rowBadge");
  item.tooltip = l10n("pin.sharedId.rowTooltip");
  item.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("list.warningForeground"));
}

// Inert annotation row (comment or separator). No command — a click does nothing.
function applyAnnotationLayout(
  item: vscode.TreeItem,
  shortcut: Shortcut,
  kind: ReturnType<typeof shortcutKind>
): void {
  item.resourceUri = undefined;
  if (kind === "separator") {
    item.label = SEPARATOR_LABEL;
    item.tooltip = l10n("annotation.separatorTooltip");
    item.contextValue = "annotationSeparator";
    item.iconPath = undefined;
    // BUG-009: 40 box-drawing dashes read as either silence or 40 repeated "dash"
    // announcements to a screen reader. role: 'separator' plus a plain-word label
    // is the ARIA-correct way to represent a divider row.
    item.accessibilityInformation = { label: l10n("a11y.separator"), role: "separator" };
  } else {
    const text = shortcut.label?.trim();
    const commentLabel = text && text.length > 0 ? text : l10n("annotation.commentEmpty");
    item.label = commentLabel;
    item.tooltip = commentLabel;
    item.contextValue = "annotationComment";
    item.iconPath = new vscode.ThemeIcon(
      "comment",
      new vscode.ThemeColor("descriptionForeground")
    );
    // A comment row has no live state, so the visible label is already the whole
    // story — set accessibilityInformation anyway for consistency with every other
    // row in the tree (BUG-009 asked for coverage across all tree items).
    item.accessibilityInformation = { label: commentLabel };
  }
}
