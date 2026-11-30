// Tests for the pure rating-prompt logic (no VS Code dependency): the use thresholds,
// the deferral reset, dismissal, and the migration from the activation-based prompt.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  shouldPromptForRating,
  useThreshold,
  useCountAfterDeferral,
  loadRateState,
  describeCountedUse,
  INITIAL_USE_THRESHOLD,
  DEFERRED_USE_INCREMENT,
  RATE_DISMISSED_KEY,
  RATE_USE_COUNT_KEY,
  RATE_DEFERRED_KEY,
  LEGACY_DISMISSED_KEY,
  LEGACY_NEXT_PROMPT_AT_KEY,
  type RatePromptState,
} from "../activation/ratePrompt";

// A reader over a plain object, standing in for globalState.get.
const reader = (values: Record<string, unknown>) => (key: string): unknown => values[key];
const state = (useCount: number, deferrals = 0, dismissed = false): RatePromptState => ({ dismissed, useCount, deferrals });

test("the first prompt is due on the 2nd use, and later ones 10 uses per deferral apart", () => {
  assert.equal(INITIAL_USE_THRESHOLD, 2);
  assert.equal(DEFERRED_USE_INCREMENT, 10);
  assert.equal(useThreshold(0), 2);
  assert.equal(useThreshold(1), 12);
  assert.equal(useThreshold(3), 32);
});

test("no prompt after the 1st use, a prompt after the 2nd", () => {
  assert.equal(shouldPromptForRating(state(1)), false);
  assert.equal(shouldPromptForRating(state(2)), true);
});

test("a count past the threshold still prompts", () => {
  assert.equal(shouldPromptForRating(state(7)), true);
});

test("a dismissed user is never prompted, whatever the count", () => {
  assert.equal(shouldPromptForRating(state(999, 0, true)), false);
});

test("after a deferral the count resets so the next prompt is exactly 10 uses later", () => {
  const reset = useCountAfterDeferral(1);
  assert.equal(reset, 2);
  assert.equal(shouldPromptForRating(state(reset + 9, 1)), false, "9 uses later is too early");
  assert.equal(shouldPromptForRating(state(reset + 10, 1)), true, "the 10th following use prompts");
  // The reset holds for later deferrals too: 10 uses after each.
  assert.equal(useThreshold(2) - useCountAfterDeferral(2), DEFERRED_USE_INCREMENT);
});

test("a fresh install starts at zero with nothing to migrate", () => {
  assert.deepEqual(loadRateState(reader({})), { state: state(0), writes: [] });
});

test("stored counts are read back, and a non-number reads as zero", () => {
  assert.deepEqual(loadRateState(reader({ [RATE_USE_COUNT_KEY]: 5, [RATE_DEFERRED_KEY]: 1 })).state, state(5, 1));
  assert.deepEqual(loadRateState(reader({ [RATE_USE_COUNT_KEY]: "5", [RATE_DEFERRED_KEY]: null })).state, state(0, 0));
});

test("the new dismissed flag means dismissed", () => {
  assert.equal(loadRateState(reader({ [RATE_DISMISSED_KEY]: true })).state.dismissed, true);
});

test("the old prompt's dismissed flag means dismissed, even beside new keys, and migrates nothing", () => {
  const loaded = loadRateState(reader({ [LEGACY_DISMISSED_KEY]: true, [LEGACY_NEXT_PROMPT_AT_KEY]: 40, [RATE_USE_COUNT_KEY]: 9 }));
  assert.equal(loaded.state.dismissed, true);
  assert.deepEqual(loaded.writes, []);
});

test("the old prompt's remind-later threshold starts the user one deferral in, written once", () => {
  const loaded = loadRateState(reader({ [LEGACY_NEXT_PROMPT_AT_KEY]: 25, "saropaWorkspace.ratePrompt.activationCount": 10 }));
  assert.deepEqual(loaded.state, state(2, 1));
  assert.deepEqual(loaded.writes, [[RATE_DEFERRED_KEY, 1], [RATE_USE_COUNT_KEY, 2]]);
});

test("the remind-later migration does not run again once a new key exists", () => {
  const loaded = loadRateState(reader({ [LEGACY_NEXT_PROMPT_AT_KEY]: 25, [RATE_USE_COUNT_KEY]: 4, [RATE_DEFERRED_KEY]: 1 }));
  assert.deepEqual(loaded.state, state(4, 1));
  assert.deepEqual(loaded.writes, []);
});

test("the old activation count alone is ignored", () => {
  assert.deepEqual(loadRateState(reader({ "saropaWorkspace.ratePrompt.activationCount": 50 })), { state: state(0), writes: [] });
});

test("the log line names the count, the threshold and whether the prompt shows", () => {
  assert.equal(describeCountedUse(state(1)), "[ratePrompt] use=1 threshold=2 prompt=hidden");
  assert.equal(describeCountedUse(state(12, 1)), "[ratePrompt] use=12 threshold=12 prompt=shown");
});
