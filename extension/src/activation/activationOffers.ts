// Activation notices: the gated-notice helper, the favorites-import offer (with its
// source watchers), the AI context default notice, and the rating prompt (shown after
// successful uses, not at activation).
// Split out of activationHelpers.ts, which re-exports all of it.

import * as vscode from "vscode";
import { ShortcutStore } from "../model/shortcutStore";

import {
  detectFavoritesFiles,
  importAllDetected,
  KNOWN_FAVORITES_SOURCES,
} from "../import/favoritesImport";

import { l10n } from "../i18n/l10n";
import { getOutputChannel } from "../exec/terminalRunner";
import {
  shouldPromptForRating,
  describeCountedUse,
  loadRateState,
  useCountAfterDeferral,
  RATE_DISMISSED_KEY,
  RATE_USE_COUNT_KEY,
  RATE_DEFERRED_KEY,
  MARKETPLACE_LISTING_URL,
  ISSUES_URL,
  MARKETPLACE_REVIEW_URL,
  OPEN_VSX_REVIEW_URL,
} from "./ratePrompt";

// Gate flag so the one-time "import existing favorites" prompt does not reappear
// once the user has answered (imported or dismissed) for this workspace.
const IMPORT_PROMPT_KEY = "saropaWorkspace.favoritesImportOffered";

// Gate flag for the one-time notice that aiContext.enabled's default flipped from
// true to false (BUG-014). globalState (not workspaceState) because the flip is a
// once-per-install fact about this user's extension version, not something scoped
// to a workspace — showing it again in every workspace the user opens would be a nag.
const AI_CONTEXT_DEFAULT_CHANGE_KEY = "aiContext.defaultChangeNotified";

// One-time notice gate (#27): every "show this at most once" site in this file (and
// ecosystemAutoPins.ts) repeated the same four-step shape — bail if the latch is
// already set, run a check, bail again if the check found nothing to show, latch
// BEFORE showing so a dismissal or a reload mid-prompt can never re-trigger it, then
// show. Centralizing the shape means a new one-time notice only supplies its own
// check/show and cannot get the latch-before-show ordering backwards (the bug this
// pattern exists to avoid). `storage` is the Memento (workspaceState for a
// per-workspace gate, globalState for a once-per-install gate) so callers keep
// choosing their own scope. `check` returns `undefined` to mean "nothing to show
// this time" (the gate is NOT latched, so it can be re-checked later); any other
// value is passed to `show` and the gate is latched.
export async function gatedNotice<T>(
  storage: vscode.Memento,
  key: string,
  check: () => Promise<T | undefined> | T | undefined,
  show: (value: T) => Promise<void> | void
): Promise<void> {
  if (storage.get<boolean>(key, false)) {
    return;
  }
  const value = await check();
  if (value === undefined) {
    return;
  }
  // Latch before running show(): the previous per-site comments called this out
  // explicitly because it is easy to get backwards — a dismissal or a reload mid-
  // prompt must not re-offer the same notice next time.
  await storage.update(key, true);
  await show(value);
}

// One-time "import existing favorites" prompt, gated per workspace by IMPORT_PROMPT_KEY.
// Detects any known favorites source, marks the gate BEFORE awaiting the user's answer
// (so a dismissal or reload mid-prompt does not re-trigger it), then imports all
// detected sources on confirm. Called once at activation and again by
// registerFavoritesImportWatchers whenever a favorites source appears or changes later.
export async function maybeOfferFavoritesImport(
  context: vscode.ExtensionContext,
  store: ShortcutStore
): Promise<void> {
  await gatedNotice(
    context.workspaceState,
    IMPORT_PROMPT_KEY,
    // check: detect any known favorites source; undefined (skip, don't latch)
    // when none is found so a source that appears later still gets offered.
    async () => {
      const detected = await detectFavoritesFiles();
      return detected.length === 0 ? undefined : detected;
    },
    // show: confirm, then import everything detected.
    async (detected) => {
      const first = detected[0];
      const action = l10n("import.promptAction");
      const choice = await vscode.window.showInformationMessage(
        l10n("import.prompt", { file: first.fileName, count: detected.length }),
        action
      );
      if (choice === action) {
        const result = await importAllDetected(store);
        vscode.window.showInformationMessage(
          l10n("import.done", {
            count: result.added,
            file: detected.map((d) => d.fileName).join(", "),
          })
        );
      }
    }
  );
}

// One-time notice for BUG-014: aiContext.enabled's default flipped from true to
// false, so an existing user who never explicitly set the setting silently lost
// their Active AI Threads shortcuts on upgrade with no explanation. Shown at most
// once per install (globalState), and only when the user's own settings do not
// already carry an explicit value — inspect() (not get()) is required here because
// get() cannot distinguish "user set it to false" from "no value, falling back to
// the new false default"; only inspect() exposes the per-scope raw values.
export function maybeNotifyAiContextDefaultChange(context: vscode.ExtensionContext): void {
  // Fire-and-forget: this must stay synchronous-looking from the caller's side (it
  // runs before store.init(), see the call site comment in extension.ts) even though
  // gatedNotice itself is async.
  void gatedNotice(
    context.globalState,
    AI_CONTEXT_DEFAULT_CHANGE_KEY,
    // check: inspect() (not get()) is required here because get() cannot distinguish
    // "user set it to false" from "no value, falling back to the new false default";
    // only inspect() exposes the per-scope raw values. Returns undefined (skip,
    // don't latch) when the user already has an explicit opinion set at any scope.
    () => {
      // Fresh-install guard: a brand-new install has empty globalState — the old
      // aiContext.enabled default (true) never applied to this user, so showing a
      // "default changed" notice would be confusing noise. keys() was added in VS Code
      // 1.78; on 1.74-1.77 it is undefined, and we accept the one-time false positive
      // on fresh installs of those older hosts (a harmless toast, latched forever).
      const keys = context.globalState.keys?.();
      if (keys && keys.length === 0) {
        return undefined;
      }
      const inspected = vscode.workspace
        .getConfiguration("saropaWorkspace")
        .inspect<boolean>("aiContext.enabled");
      const explicitlySet =
        inspected?.globalValue !== undefined ||
        inspected?.workspaceValue !== undefined ||
        inspected?.workspaceFolderValue !== undefined;
      return explicitlySet ? undefined : true;
    },
    // show: an action button, not a bare acknowledgment — the notice exists so the
    // user can act on it (turn the feature back on), so it persists until dismissed
    // rather than auto-clearing like a transient confirmation (STYLEGUIDE.md 4.1a).
    () => {
      const openSettings = l10n("aiContext.defaultChangeNotice.openSettings");
      void vscode.window
        .showInformationMessage(l10n("aiContext.defaultChangeNotice"), openSettings)
        .then((choice) => {
          if (choice === openSettings) {
            void vscode.commands.executeCommand(
              "workbench.action.openSettings",
              "saropaWorkspace.aiContext.enabled"
            );
          }
        });
    }
  );
}

// Arm watchers so the one-time import offer also fires when a favorites source
// APPEARS or CHANGES after activation — a user who installs Saropa first and then
// uses another favorites extension (or a teammate who pulls a `.favorites.json`
// mid-session) would otherwise never be offered the import. maybeOfferFavoritesImport
// owns the gate: it prompts at most once per workspace until acted on or dismissed,
// so re-running it on every file event is safe and cannot nag. A broad `**/<name>`
// glob covers folders added later too; when an event names a file the root-only
// detector does not recognize, the offer is a no-op (it gates nothing).
export function registerFavoritesImportWatchers(
  context: vscode.ExtensionContext,
  store: ShortcutStore
): void {
  const offer = (): void => void maybeOfferFavoritesImport(context, store);
  for (const source of KNOWN_FAVORITES_SOURCES) {
    const watcher = vscode.workspace.createFileSystemWatcher(`**/${source.fileName}`);
    watcher.onDidCreate(offer, undefined, context.subscriptions);
    watcher.onDidChange(offer, undefined, context.subscriptions);
    // The watcher itself is disposable (its native file handle); dispose on reload
    // so it does not survive and double-fire.
    context.subscriptions.push(watcher);
  }
  // The settings-key sources (howardzuo `favorites.resources`, sabitovvt
  // `favoritesPanel.*`) have no file on disk; a change to their configuration is
  // the equivalent "appeared" signal.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration("favorites.resources") ||
        e.affectsConfiguration("favoritesPanel.commands") ||
        e.affectsConfiguration("favoritesPanel.commandsForWorkspace")
      ) {
        offer();
      }
    })
  );
}

// True while a call is counting a use or waiting on its toast. The toast stays pending
// until the user answers, and the stored dismiss / defer state is written only then, so
// without this a use finishing meanwhile would open a second toast. Module state, so it
// is per window (each window has its own extension host).
let ratePromptInFlight = false;

/**
 * Counts one successful use the user started, then shows the rating toast when the
 * count reaches the threshold. Called through the run layer's use listener,
 * fire-and-forget: a use made while a toast is open is ignored (not counted), and a
 * failure here is logged and never reaches the run that triggered it.
 */
export async function maybePromptForRating(context: vscode.ExtensionContext): Promise<void> {
  if (ratePromptInFlight) {
    return;
  }
  // Set before the first await so two uses cannot both pass the check.
  ratePromptInFlight = true;
  try {
    await countUseAndPrompt(context);
  } catch (err) {
    getOutputChannel().appendLine(
      `[ratePrompt] failed: ${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    // Released even on failure, or one error would silence the prompt until reload.
    ratePromptInFlight = false;
  }
}

/**
 * The body of maybePromptForRating; call only through it, for the in-flight guard.
 *
 * Two windows share globalState but not the guard: each reads the count and writes
 * count + 1 without a lock, so two uses finishing at the same moment in different
 * windows can count once, and both windows can show a toast. Both are accepted: a
 * lost count only delays the prompt by one use, and dismissal is read first on every
 * call, so once either window stores it, neither counts nor asks again.
 */
async function countUseAndPrompt(context: vscode.ExtensionContext): Promise<void> {
  const gs = context.globalState;
  const { state, writes } = loadRateState((key) => gs.get(key));
  // Dismissed (here or by the old prompt): nothing is counted or shown again.
  if (state.dismissed) {
    return;
  }
  // One-time migration from the activation-based prompt's "remind later" state.
  for (const [key, value] of writes) {
    await gs.update(key, value);
  }

  const counted = { ...state, useCount: state.useCount + 1 };
  await gs.update(RATE_USE_COUNT_KEY, counted.useCount);
  // One line per counted use, so "why did / didn't the prompt show?" is answered
  // from the output channel rather than by trial and error.
  getOutputChannel().appendLine(describeCountedUse(counted));
  if (!shouldPromptForRating(counted)) {
    return;
  }

  const rateMarketplace = l10n("ratePrompt.rateMarketplace");
  const rateOpenVsx = l10n("ratePrompt.rateOpenVsx");
  const notNow = l10n("ratePrompt.notNow");
  const never = l10n("ratePrompt.never");
  // The URLs are parameters, not catalog text, so a translation cannot alter them.
  // VS Code renders the message's Markdown links; clicking one does not resolve the
  // toast and cannot be detected, so it changes no state.
  const choice = await vscode.window.showInformationMessage(
    l10n("ratePrompt.message", { storeUrl: MARKETPLACE_LISTING_URL, issuesUrl: ISSUES_URL }),
    rateMarketplace,
    rateOpenVsx,
    notNow,
    never
  );

  if (choice === rateMarketplace || choice === rateOpenVsx) {
    // Rated, or at least opened the review page: never ask again.
    await gs.update(RATE_DISMISSED_KEY, true);
    const url = choice === rateMarketplace ? MARKETPLACE_REVIEW_URL : OPEN_VSX_REVIEW_URL;
    void vscode.env.openExternal(vscode.Uri.parse(url));
  } else if (choice === never) {
    await gs.update(RATE_DISMISSED_KEY, true);
  } else {
    // "Not now", or the toast closed without a choice: put it off, and reset the
    // count so the next prompt is exactly the increment away.
    const deferrals = counted.deferrals + 1;
    await gs.update(RATE_DEFERRED_KEY, deferrals);
    await gs.update(RATE_USE_COUNT_KEY, useCountAfterDeferral(deferrals));
  }
}
