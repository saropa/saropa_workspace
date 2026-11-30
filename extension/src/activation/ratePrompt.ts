/**
 * Pure rating-prompt helpers (no `vscode` import so they can be unit-tested
 * headlessly): the thresholds, the stored-state shape, the decision, the deferral
 * reset and the migration from the activation-based prompt. The VS Code toast and
 * the in-flight guard live in activationOffers.ts.
 */

/** Successful uses before the first prompt: the user has seen the extension work. */
export const INITIAL_USE_THRESHOLD = 2;

/** Further successful uses required after each "Not now" (or a closed toast). */
export const DEFERRED_USE_INCREMENT = 10;

/** globalState key: the user rated or chose "Don’t ask again"; never ask again. */
export const RATE_DISMISSED_KEY = "saropaWorkspace.rate.dismissed";

/** globalState key: successful uses counted toward the next prompt. */
export const RATE_USE_COUNT_KEY = "saropaWorkspace.rate.useCount";

/** globalState key: how many times the prompt was put off. */
export const RATE_DEFERRED_KEY = "saropaWorkspace.rate.deferred";

/**
 * Keys of the activation-based prompt this replaces. Read only for the migration
 * below and never written: a user who opted out there must never be asked again,
 * and one who put it off starts one deferral in.
 */
export const LEGACY_DISMISSED_KEY = "saropaWorkspace.ratePrompt.dismissed";
export const LEGACY_NEXT_PROMPT_AT_KEY = "saropaWorkspace.ratePrompt.nextPromptAt";

/** Marketplace listing page (not the review tab), linked from the toast text. */
export const MARKETPLACE_LISTING_URL =
  "https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace";

/** This repository's issue tracker, linked from the toast text. */
export const ISSUES_URL = "https://github.com/saropa/saropa_workspace/issues";

/** Marketplace review tab; the fragment opens the rating form directly. */
export const MARKETPLACE_REVIEW_URL =
  "https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace&ssr=false#review-details";

/** Open VSX reviews page for the same extension id. */
export const OPEN_VSX_REVIEW_URL = "https://open-vsx.org/extension/saropa/saropa-workspace/reviews";

/** The stored values the prompt decision reads, after migration. */
export interface RatePromptState {
  /** True when the user rated or opted out; nothing is counted or shown again. */
  readonly dismissed: boolean;
  /** Successful uses counted so far, including the one being handled. */
  readonly useCount: number;
  /** How many times the prompt was put off. */
  readonly deferrals: number;
}

/** Reads one stored value by key (globalState.get, or a test map). */
export type StateReader = (key: string) => unknown;

/** The state to start from, plus the values migration must write before counting. */
export interface LoadedRateState {
  readonly state: RatePromptState;
  /** Key/value pairs to persist once; empty when nothing was migrated. */
  readonly writes: ReadonlyArray<readonly [string, number]>;
}

/** The use count at which the prompt shows for a given number of deferrals. */
export function useThreshold(deferrals: number): number {
  return INITIAL_USE_THRESHOLD + deferrals * DEFERRED_USE_INCREMENT;
}

/** True when the prompt is due: not dismissed, and the count reached the threshold. */
export function shouldPromptForRating(state: RatePromptState): boolean {
  if (state.dismissed) {
    return false;
  }
  return state.useCount >= useThreshold(state.deferrals);
}

/**
 * The use count to store after a deferral, so the next prompt lands exactly
 * DEFERRED_USE_INCREMENT uses later. Without this reset, a count that already ran
 * past the threshold (a toast left unanswered across reloads keeps counting) would
 * bring the prompt back early.
 */
export function useCountAfterDeferral(newDeferrals: number): number {
  return useThreshold(newDeferrals) - DEFERRED_USE_INCREMENT;
}

/** A stored number, or the fallback when the value is missing or not a number. */
function storedNumber(read: StateReader, key: string, fallback: number): number {
  const value = read(key);
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Reads the stored state, migrating from the activation-based prompt:
 *  - the old dismissed flag always counts as dismissed, checked before anything
 *    else, so nobody who opted out there is asked again;
 *  - an old "remind later" threshold, while no new key exists yet, starts the user
 *    one deferral in (written back, so it applies once);
 *  - the old activation count is ignored.
 */
export function loadRateState(read: StateReader): LoadedRateState {
  if (read(RATE_DISMISSED_KEY) === true || read(LEGACY_DISMISSED_KEY) === true) {
    return { state: { dismissed: true, useCount: 0, deferrals: 0 }, writes: [] };
  }
  const hasNewState = [RATE_DISMISSED_KEY, RATE_USE_COUNT_KEY, RATE_DEFERRED_KEY].some(
    (key) => read(key) !== undefined
  );
  if (!hasNewState && read(LEGACY_NEXT_PROMPT_AT_KEY) !== undefined) {
    const deferrals = 1;
    const useCount = useCountAfterDeferral(deferrals);
    return {
      state: { dismissed: false, useCount, deferrals },
      writes: [
        [RATE_DEFERRED_KEY, deferrals],
        [RATE_USE_COUNT_KEY, useCount],
      ],
    };
  }
  return {
    state: {
      dismissed: false,
      useCount: storedNumber(read, RATE_USE_COUNT_KEY, 0),
      deferrals: storedNumber(read, RATE_DEFERRED_KEY, 0),
    },
    writes: [],
  };
}

/**
 * The output-channel line for one counted use. Mirrors shouldPromptForRating so the
 * log never disagrees with what the user saw.
 */
export function describeCountedUse(state: RatePromptState): string {
  const shown = shouldPromptForRating(state) ? "shown" : "hidden";
  return `[ratePrompt] use=${state.useCount} threshold=${useThreshold(state.deferrals)} prompt=${shown}`;
}
