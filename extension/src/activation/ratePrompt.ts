// The one-time rating prompt: a single information message, shown at the first
// activation after an install or an update that ships it, and never again.

import * as vscode from "vscode";
import { l10n } from "../i18n/l10n";
import { getOutputChannel } from "../exec/terminalRunner";

/** globalState key: the prompt was shown once, so it never shows again. */
export const RATE_PROMPT_SHOWN_KEY = "saropaWorkspace.ratePrompt.shown";

/**
 * globalState key written by the 2.13.0 prompt's "Rate It" / "No Thanks". Read only:
 * a user who already answered that prompt is never asked again.
 */
export const RATE_PROMPT_DISMISSED_KEY = "saropaWorkspace.ratePrompt.dismissed";

/** The package.json fields the message and the store links are built from. */
interface ManifestIds {
  readonly displayName: string;
  readonly publisher: string;
  readonly name: string;
}

/** Marketplace review tab; the fragment opens the rating form directly. */
export function marketplaceReviewUrl(ids: ManifestIds): string {
  return `https://marketplace.visualstudio.com/items?itemName=${ids.publisher}.${ids.name}&ssr=false#review-details`;
}

/** Open VSX reviews page for the same extension id. */
export function openVsxReviewUrl(ids: ManifestIds): string {
  return `https://open-vsx.org/extension/${ids.publisher}/${ids.name}/reviews`;
}

/**
 * Shows the rating prompt once, ever. Activation calls it without awaiting, so the
 * user's answer never holds activation up; any failure is logged to the shared output
 * channel and never reaches activation.
 */
export async function maybePromptForRating(context: vscode.ExtensionContext): Promise<void> {
  try {
    const state = context.globalState;
    // Already shown here, or answered on the 2.13.0 prompt: never ask again.
    if (state.get(RATE_PROMPT_SHOWN_KEY) === true || state.get(RATE_PROMPT_DISMISSED_KEY) === true) {
      return;
    }
    // VS Code resolves the manifest's %key% placeholders before exposing packageJSON,
    // so displayName is the localized name, not the placeholder.
    const ids = context.extension.packageJSON as ManifestIds;
    // Saved before the toast opens, so closing the toast (or the window) can never
    // bring the prompt back.
    await state.update(RATE_PROMPT_SHOWN_KEY, true);

    const rateMarketplace = l10n("ratePrompt.rateMarketplace");
    const rateOpenVsx = l10n("ratePrompt.rateOpenVsx");
    const choice = await vscode.window.showInformationMessage(
      l10n("ratePrompt.message", { name: ids.displayName }),
      rateMarketplace,
      rateOpenVsx
    );
    // Closing the toast resolves undefined: nothing to open, and the flag is already saved.
    if (choice === rateMarketplace) {
      await vscode.env.openExternal(vscode.Uri.parse(marketplaceReviewUrl(ids)));
    } else if (choice === rateOpenVsx) {
      await vscode.env.openExternal(vscode.Uri.parse(openVsxReviewUrl(ids)));
    }
  } catch (err) {
    getOutputChannel().appendLine(
      `[ratePrompt] failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}
