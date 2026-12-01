import * as vscode from "vscode";
import { Shortcut } from "../model/shortcut";
import { nextOccurrence } from "../exec/schedule";
import { RunResult } from "../exec/runStatus";
import type { ScheduleError } from "../exec/scheduleErrors";
import { ShortcutBadge, formatBadgeDelta } from "../exec/shortcutBadges";
import { MetricBadge } from "../exec/metricBadges";
import {
  formatNextRun,
  actionSummary,
  formatExpiryInstant,
  formatRunTooltip,
  formatDiagTooltip,
  formatTestTooltip,
} from "./shortcutRowFormatting";
import { l10n } from "../i18n/l10n";
import { tintDisplayName } from "./tintHexResolver";

// The tooltip-lines assembly phase of ShortcutTreeItem's constructor, split out so the
// class body stays a short sequence of builder calls. Returns the ordered lines
// (never a joined string), matching the function's name; the constructor joins them
// with "\n". The assembly itself is further split into per-concern helpers below (the
// full sequence is over 100 lines even as one phase) so each stays under the
// project's function-length cap.

// The raw inputs the hover's lines are built from. Mirrors the subset of
// ShortcutTreeItem constructor parameters this phase actually reads. `metricText` is
// passed in rather than recomputed here so the hover's metric line always matches the
// row's (see shortcutRowDescription.ts, which computes it once).
export interface ShortcutTooltipInput {
  readonly shortcut: Shortcut;
  readonly masked: boolean;
  readonly isFile: boolean;
  readonly resolvedUri: vscode.Uri | undefined;
  readonly isRunning: boolean;
  readonly isStopping: boolean;
  readonly missing: boolean;
  readonly lockedBy: string | undefined;
  readonly lastRun: RunResult | undefined;
  readonly sweepBadge: ShortcutBadge | undefined;
  // The badge from the run before the current one, so the hover can show a
  // ▲/▼ trend direction ("▼2 since last run").
  readonly previousBadge: ShortcutBadge | undefined;
  readonly runCount: number;
  readonly metricBadge: MetricBadge | undefined;
  readonly metricText: string | undefined;
  readonly untapped: boolean;
  // The custom tint color ID (e.g. "saropaWorkspace.tint.red") when a user has
  // chosen a color for this shortcut via Customize.
  readonly customColor: string | undefined;
  // True when this manual pin's path matches an auto-pin pattern (the auto
  // was suppressed). Drives a tooltip line so the user knows removing this
  // pin will bring back the auto-shortcut.
  readonly shadowsAuto: boolean;
  // The owning workspace folder's name when 2+ folders are open and the
  // shortcut is project-scoped — surfaces which config file owns it.
  readonly owningFolder: string | undefined;
  // True when the stored id is shared; the hover says how to repair it.
  readonly sharedId?: boolean;
  // The last scheduled run's error, until a later scheduled run succeeds.
  readonly scheduleError?: ScheduleError;
}

// The lead lines: the shortcut's description (recipes only, suppressed while masked)
// followed by the target/action line. Tooltip shows the full target (the complete URL
// for a url shortcut), even though the row only shows the host — the hover is where the
// detail belongs. A masked shortcut replaces the target line with a generic notice: the
// hover is a passive surface that can sit on a shared screen, so it must never carry
// the real path. The real name is named only at the deliberate reveal confirm (see
// openShortcut).
function buildTooltipHeaderLines(input: ShortcutTooltipInput): string[] {
  const { shortcut, masked, isFile, resolvedUri } = input;
  const targetLine = masked
    ? l10n("mask.tooltip")
    : isFile
      ? resolvedUri
        ? resolvedUri.fsPath
        : shortcut.path
      : shortcut.action?.kind === "url"
        ? shortcut.action.url ?? ""
        : actionSummary(shortcut);
  // A recipe's description (what it does + what it was detected from) leads the
  // hover so the catalog prose is one mouse-over away, with the concrete target
  // on the next line. Stored/file shortcuts have no description and start at target.
  // A masked shortcut shows only the generic notice (its description, if any, could
  // leak).
  return shortcut.description && !masked
    ? [shortcut.description, targetLine]
    : [targetLine];
}

// The current-state lines: what the shortcut is doing right now (running/stopping/
// paused/next scheduled run), then the notices that explain why it might be blocked
// or worth a second look (missing target, recipe click hint, dependency lock, time-
// bomb expiry). Suppressed while running/stopping where live state already answers
// the question these notices exist to answer.
function buildTooltipStatusLines(
  input: ShortcutTooltipInput,
  nextLabel: string | undefined
): string[] {
  const { shortcut, isRunning, isStopping, missing, lockedBy } = input;
  const lines: string[] = [];
  if (input.sharedId) {
    lines.push(l10n("pin.sharedId.rowTooltip"));
  }
  if (isStopping) {
    lines.push(l10n("run.stoppingTooltip"));
  } else if (isRunning) {
    lines.push(l10n("run.runningTooltip"));
  } else if (shortcut.paused) {
    lines.push(l10n("pause.tooltip"));
  } else if (nextLabel) {
    lines.push(l10n("schedule.nextRun", { time: nextLabel }));
  }
  // A deleted/moved target is the most actionable fact about the row; surface it
  // in the hover even when a schedule or last-run line would otherwise show.
  if (isFileMissing(missing, isRunning, isStopping)) {
    lines.push(l10n("pin.missingTooltip"));
  }
  // Recipe shortcuts do not run on a single click (they would fire a heavy task);
  // tell the user a single click shows details and the play button runs it.
  if (shortcut.isRecipe && !isRunning && !isStopping) {
    lines.push(l10n("recipe.clickHint"));
  }
  // A locked shortcut names the prerequisite it is waiting on, so the hover explains
  // why running it is blocked and what to run first.
  if (lockedBy && !isRunning && !isStopping) {
    lines.push(l10n("depends.lockedTooltip", { dep: lockedBy }));
  }
  // A shortcut with expiry set (WOW #9) explains its pending self-removal in the hover:
  // the exact instant for a wall-clock expiry, the branch for a branch expiry. Both
  // lines show when both conditions are set (either one removes the shortcut).
  if (shortcut.expires && !isRunning && !isStopping) {
    if (shortcut.expires.at !== undefined) {
      lines.push(
        l10n("expiry.tooltip.at", { when: formatExpiryInstant(shortcut.expires.at) })
      );
    }
    if (shortcut.expires.onBranchAway !== undefined) {
      lines.push(
        l10n("expiry.tooltip.branch", { branch: shortcut.expires.onBranchAway })
      );
    }
  }
  return lines;
}

// True only while resting (no run in progress) with the shortcut's target gone.
// Named as "file" missing for readability, but there is no separate isFile check
// here: `missing` is store.isMissing(shortcut.id), and recomputeMissing only ever
// adds a file-kind shortcut's id to that set (see shortcutStoreRefresh.ts), so
// `missing` can never be true for a non-file shortcut in the first place.
function isFileMissing(missing: boolean, isRunning: boolean, isStopping: boolean): boolean {
  return missing && !isRunning && !isStopping;
}

// The outcome lines: the most recent run's result, the last lint/test sweep's
// breakdown, and the lifetime run count — the "how did it go, and how much has this
// shortcut earned its place" half of the hover.
function buildTooltipOutcomeLines(input: ShortcutTooltipInput): string[] {
  const { lastRun, sweepBadge, previousBadge, runCount, isRunning, isStopping } = input;
  const lines: string[] = [];
  // Always surface the last run in the tooltip, even when a schedule badge is
  // showing, so the most recent outcome is one hover away. A failure points at
  // the output channel (Show Output in the shortcut's context menu).
  if (lastRun) {
    lines.push(formatRunTooltip(lastRun));
  }
  if (input.scheduleError && input.shortcut.schedule) {
    lines.push(formatScheduleError(input.scheduleError, input.masked));
  }
  // The last sweep's full breakdown in words (the row shows only compact glyphs),
  // so the hover answers "what did the lint sweep / test run actually find".
  if (sweepBadge && !isRunning && !isStopping) {
    const diagLine = formatDiagTooltip(sweepBadge);
    if (diagLine) {
      lines.push(diagLine);
    }
    const testLine = formatTestTooltip(sweepBadge);
    if (testLine) {
      lines.push(testLine);
    }
    // ▲/▼ trend direction vs the previous sweep, so the hover answers "is it
    // getting better or worse" without needing a full history or webview.
    const delta = formatBadgeDelta(sweepBadge, previousBadge);
    if (delta) {
      lines.push(l10n("sweep.deltaTooltip", { delta }));
    }
  }
  // Lifetime run total, so the hover answers "how much does this shortcut earn its
  // place?" beyond the single most-recent outcome above. Shown only once it has
  // run at least once (a zero count is noise, and is also what a disabled-
  // telemetry shortcut reports).
  if (runCount > 0) {
    lines.push(l10n("run.countTooltip", { count: runCount }));
  }
  return lines;
}

// The reason can quote a path or file name, so a masked row gives only the time. The hover
// is a plain string (never Markdown), so the text needs no escaping; it is kept to one line.
function formatScheduleError(error: ScheduleError, masked: boolean): string {
  const time = formatExpiryInstant(error.at);
  return masked
    ? l10n("schedule.errorTooltipMasked", { time })
    : l10n("schedule.errorTooltip", { time, error: error.message.replace(/\s+/g, " ") });
}

// The metadata + footer lines: classification tags, branch link, live metric, the
// untapped marker, and the click-gesture reminder — organizational facts about the
// shortcut rather than its current run state.
function buildTooltipMetadataLines(input: ShortcutTooltipInput): string[] {
  const { shortcut, masked, customColor, metricText, metricBadge, untapped, shadowsAuto, isRunning, isStopping, owningFolder } = input;
  const lines: string[] = [];
  // In a multi-root workspace, name the workspace folder that owns this project
  // shortcut so the user knows which .vscode/saropa-workspace.json it lives in.
  // Suppressed when masked — the folder name narrows identity, defeating the mask.
  if (owningFolder && !masked) {
    lines.push(l10n("folder.tooltip", { folder: owningFolder }));
  }
  // Name the shortcut's mode tags in the hover (WOW #17), so the full set is one
  // mouse-over away even when the row truncates the chips.
  if (shortcut.tags && shortcut.tags.length > 0) {
    lines.push(
      l10n("tag.tooltip", { tags: shortcut.tags.map((t) => `#${t}`).join(" ") })
    );
  }
  // Name the custom tint so the hover confirms which color the user applied.
  if (customColor) {
    const colorName = tintDisplayName(customColor);
    if (colorName) {
      lines.push(l10n("tint.tooltip", { color: colorName }));
    }
  }
  // Name the branch this shortcut is linked to (WOW #3), so the hover explains why it
  // shows on some branches and not others.
  if (shortcut.branch !== undefined) {
    lines.push(l10n("branch.tooltip", { branch: shortcut.branch }));
  }
  // Name the live metric in the hover: the current value, and — when it is over a
  // size threshold — that fact in words, so the warning tint is explained.
  if (metricText) {
    lines.push(
      metricBadge?.over
        ? l10n("metric.overTooltip", { value: metricText })
        : l10n("metric.tooltip", { value: metricText })
    );
  }
  // A manual pin that shadows an auto-pin: explain in the hover so the user
  // knows that removing this pin will bring back the auto-seeded shortcut.
  // Suppressed when masked (leaks that the target matches a pattern).
  if (shadowsAuto && !masked) {
    lines.push(l10n("shadowsAuto.tooltip"));
  }
  // Explain the untapped dot in words, so the hover answers "why is this row marked
  // and what clears it". Suppressed while running/stopping, where live state is what
  // the hover should lead with (and a running shortcut is already marked tapped).
  if (untapped && !isRunning && !isStopping) {
    lines.push(l10n("untapped.rowTooltip"));
  }
  // The single/double-click gesture model, stated as a hover footer so the
  // extension's core interaction is always one mouse-over away (UI plan, Phase 3).
  // Recipe shortcuts have their own click hint above (single click = details, play =
  // run), so the generic line would contradict them; a running/stopping shortcut is
  // mid-action and a gesture reminder there is noise.
  if (!shortcut.isRecipe && !isRunning && !isStopping) {
    lines.push(l10n("pin.gestureHint"));
  }
  return lines;
}

// Assemble the ordered hover lines for a shortcut tree row: the target/action, live
// state, missing/lock/expiry/recipe notices, the last run's outcome, sweep and metric
// summaries, and the click-gesture footer.
export function buildShortcutTooltipLines(input: ShortcutTooltipInput): string[] {
  // The next-scheduled-run instant, recomputed here (identically to the row's badge)
  // so the hover's "next run" line does not require threading the value through both
  // builders.
  const next = input.shortcut.schedule
    ? nextOccurrence(input.shortcut.schedule, Date.now())
    : undefined;
  const nextLabel = next !== undefined ? formatNextRun(next) : undefined;

  return [
    ...buildTooltipHeaderLines(input),
    ...buildTooltipStatusLines(input, nextLabel),
    ...buildTooltipOutcomeLines(input),
    ...buildTooltipMetadataLines(input),
  ];
}
