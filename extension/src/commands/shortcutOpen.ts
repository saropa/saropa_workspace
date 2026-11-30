import * as vscode from "vscode";
import { ShortcutStore } from "../model/shortcutStore";
import { Shortcut, shortcutKind, isAnnotationShortcut } from "../model/shortcut";
import { tappedShortcuts } from "../model/tappedShortcuts";
import { telemetry } from "../exec/telemetry";
import { shortcutDisplayName } from "../model/shortcutDisplayName";
import { l10n } from "../i18n/l10n";
import { fileExists, handleMissingFile } from "./missingShortcut";
import { runShortcutCommand } from "./shortcutExecution";
import { startTailFollow } from "./shortcutTailFollow";
import { showActionInfo } from "./shortcutPeek";

// The single-click "open" surface for a shortcut: resolving/opening its file, the
// masked-file reveal gate, and the line-jump flash. Missing-file recovery lives in
// missingShortcut.ts. Split out of shortcutInteraction.ts; tail-follow and the non-file info modal
// live in their own sibling files since openShortcut hands off to both.

// The single-click entry point for a shortcut: a url opens directly (safe and instant,
// so it follows the file gesture), any other non-file recipe shows its info panel instead
// of running (a click must never fire a side-effecting shell/command/macro), and a file
// resolves its uri, recovers from a missing target, gates a masked reveal, opens it, marks
// it tapped/recent, then applies tail-follow or a line jump.
export async function openShortcut(store: ShortcutStore, shortcut: Shortcut): Promise<void> {
  // A comment / separator annotation has nothing to open — it only labels or
  // divides the list. Inert by design (its tree row also carries no command, so
  // this guards only the command-palette / keybinding paths).
  if (isAnnotationShortcut(shortcut)) {
    return;
  }
  // Opening counts as "tapping" the shortcut: it clears the shortcut's untapped dot
  // (a discovery cue for unused shortcuts).
  void tappedShortcuts.mark(shortcut.id);
  // A url/website shortcut opens the site directly on a single click — a website is
  // safe and instant, so it follows the product's single-click-opens gesture exactly
  // like a file, rather than the info-then-run path the heavier recipes take. Routed
  // through the normal run path (which calls openExternal + a toast naming the site).
  const kind = shortcutKind(shortcut);
  if (kind === "url") {
    await runShortcutCommand(store, shortcut);
    return;
  }
  // Every other non-file shortcut (shell/command/macro/routine) must NOT run on a
  // single click — a shell or scheduled recipe is a heavy, side-effecting task.
  // Instead, a single click shows what it does and offers to run or promote it. The
  // play button / double-click is the deliberate "run" path.
  if (kind !== "file") {
    await showActionInfo(store, shortcut);
    return;
  }
  const uri = store.resolveUri(shortcut);
  // Both an unresolvable path and an absent file go to the shared recovery prompt,
  // which opens the file again once it has been re-pointed.
  if (!uri || !(await fileExists(uri))) {
    await handleMissingFile(store, shortcut, { uri, retry: (s) => openShortcut(store, s) });
    return;
  }
  // Masked / vault shortcut (WOW #26 — the screen-share guard): a stray click must never
  // instantly display a secret file. Gate the open behind a modal reveal confirm that
  // names the real target — the one place the real name is surfaced, and only on a
  // deliberate confirm (the modal blocks, so a single errant click cannot fall
  // through to Reveal). Cancel (any non-Reveal result) leaves the file unopened. This
  // gates the OPEN; it cannot redact an already-open document (no API blurs editor
  // text), which is the documented fidelity limit of this feature.
  if (shortcut.masked) {
    const name = shortcutDisplayName(shortcut);
    const reveal = l10n("mask.revealAction");
    const choice = await vscode.window.showWarningMessage(
      l10n("mask.revealConfirm", { name }),
      { modal: true, detail: l10n("mask.revealDetail") },
      reveal
    );
    if (choice !== reveal) {
      return;
    }
  }
  // Preview mode (opt-in, default off) opens a single click in VS Code's native
  // transient tab (italic title), so clicking through a group of reference shortcuts
  // reuses one tab instead of flooding the editor. When off, shortcuts open as
  // permanent tabs — the long-standing default. Promotion to a permanent tab is
  // handled natively (editing the file) or by the double-click path, which always
  // opens with preview:false.
  const usePreview = vscode.workspace
    .getConfiguration("saropaWorkspace")
    .get<boolean>("previewMode.enabled", false);
  const editor = await vscode.window.showTextDocument(uri, { preview: usePreview });
  // Record the open in the Recent list so a just-opened file shortcut is one click from
  // re-opening — the Recent group is no longer run-only. Distinct from a run: this
  // does NOT bump the lifetime run count (an open is not a run). The tappedShortcuts.mark
  // above already cleared this shortcut's untapped dot; this adds the recency
  // entry. Only file shortcuts reach here (the non-file branch returned above), which is
  // exactly the "opened a file" semantics the Recent-on-open behavior targets.
  void telemetry.recordOpen(shortcut.id);
  // A tail-follow shortcut (WOW #5) opens at the end and stays pinned there as the file
  // grows; it supersedes a line jump, since following means "show me the newest
  // lines", not "land on line N". A plain line shortcut (WOW #22) jumps + flashes.
  if (shortcut.tailFollow) {
    startTailFollow(editor);
  } else if (shortcut.line !== undefined) {
    revealAndFlashLine(editor, shortcut.line);
  }
}

// Reusable decoration for the line-shortcut flash. A single shared type is created once
// (creating one per call leaks decoration types) and toggled on/off around a brief
// highlight so the jumped-to line is visually obvious without a permanent mark.
const lineFlashDecoration = vscode.window.createTextEditorDecorationType({
  backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
  isWholeLine: true,
});

// Scroll a freshly-opened editor to a shortcut's 1-based target line, place the cursor
// there, and flash the line briefly. The line is clamped to the document length so a
// shortcut that drifted past the end (edits removed lines) still lands on a valid line.
function revealAndFlashLine(editor: vscode.TextEditor, oneBasedLine: number): void {
  const lastLine = editor.document.lineCount - 1;
  const zeroBased = Math.min(Math.max(oneBasedLine - 1, 0), lastLine);
  const range = editor.document.lineAt(zeroBased).range;
  editor.selection = new vscode.Selection(range.start, range.start);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
  editor.setDecorations(lineFlashDecoration, [range]);
  // Clear the highlight after a moment so it reads as a flash, not a permanent mark.
  // Wrapped because the editor may be disposed (tab closed) by the time this fires;
  // setDecorations on a gone editor would otherwise throw.
  setTimeout(() => {
    try {
      editor.setDecorations(lineFlashDecoration, []);
    } catch {
      // Editor closed before the flash cleared — nothing to clear.
    }
  }, 1200);
}
