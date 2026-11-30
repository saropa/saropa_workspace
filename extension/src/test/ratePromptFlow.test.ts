// Tests for the rating toast flow (maybePromptForRating): counting a use, the
// threshold, the exact message and buttons, what each answer stores and opens, the
// in-flight guard, the migration from the activation-based prompt, and that a failure
// is contained. Driven against the vscode stub and an in-memory globalState.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type * as vscode from "vscode";
import { __infoMessages, __infoCalls, __setInfoAnswer, __resetInfo, __externalOpens, __resetEnv } from "./_stub/vscode";
import type { FakeOutputChannel } from "./_stub/vscodeOutput";
import { fakeContext } from "./_stub/context";
import { maybePromptForRating } from "../activation/activationOffers";
import { getOutputChannel } from "../exec/terminalRunner";
import { settle } from "./settle";
import {
  RATE_DISMISSED_KEY,
  RATE_USE_COUNT_KEY,
  RATE_DEFERRED_KEY,
  LEGACY_DISMISSED_KEY,
  LEGACY_NEXT_PROMPT_AT_KEY,
} from "../activation/ratePrompt";

// The English text and links the proposal specifies, written out in full so a catalog
// or URL change that drifts from it fails here.
const STORE = "https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace";
const ISSUES = "https://github.com/saropa/saropa_workspace/issues";
const MARKETPLACE_REVIEW = "https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace&ssr=false#review-details";
const OPEN_VSX_REVIEW = "https://open-vsx.org/extension/saropa/saropa-workspace/reviews";
const MESSAGE =
  "Finding Saropa Workspace helpful? A quick rating or review helps other developers find it, and it really " +
  "motivates the people building it. Every one counts! If it could be more helpful, please raise an issue report. " +
  `[View the store page](${STORE}) · [Report an issue](${ISSUES})`;
const BUTTONS = ["Rate on Marketplace", "Rate on Open VSX", "Not now", "Don’t ask again"];

let context: vscode.ExtensionContext;
const gs = (key: string): unknown => context.globalState.get(key);
const use = (): Promise<void> => maybePromptForRating(context);
const toasts = (): number => __infoMessages().length;

/** Counts `n` uses in sequence, each finishing before the next. */
async function uses(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await use();
  }
}

beforeEach(() => {
  context = fakeContext();
  __resetInfo();
  __resetEnv();
  getOutputChannel().clear();
});

afterEach(() => {
  __resetInfo();
  __resetEnv();
});

test("no toast after the 1st use; the 2nd shows the exact message and the four buttons in order", async () => {
  await use();
  assert.equal(toasts(), 0);
  assert.equal(gs(RATE_USE_COUNT_KEY), 1);
  await use();
  assert.deepEqual([...__infoMessages()], [MESSAGE]);
  assert.deepEqual(__infoCalls()[0].buttons, BUTTONS);
});

test("each counted use writes one output-channel line with the count, threshold and outcome", async () => {
  await uses(2);
  assert.deepEqual((getOutputChannel() as unknown as FakeOutputChannel).lines, [
    "[ratePrompt] use=1 threshold=2 prompt=hidden",
    "[ratePrompt] use=2 threshold=2 prompt=shown",
  ]);
});

test("Rate on Marketplace opens the review tab and the prompt never returns", async () => {
  __setInfoAnswer((_m, buttons) => buttons[0]);
  await uses(2);
  assert.deepEqual([...__externalOpens()], [MARKETPLACE_REVIEW]);
  assert.equal(gs(RATE_DISMISSED_KEY), true);
  await uses(30);
  assert.equal(toasts(), 1);
  assert.equal(gs(RATE_USE_COUNT_KEY), 2, "nothing is counted after dismissal");
});

test("Rate on Open VSX opens the Open VSX reviews page and dismisses", async () => {
  __setInfoAnswer((_m, buttons) => buttons[1]);
  await uses(2);
  assert.deepEqual([...__externalOpens()], [OPEN_VSX_REVIEW]);
  assert.equal(gs(RATE_DISMISSED_KEY), true);
});

test("Don’t ask again dismisses without opening anything", async () => {
  __setInfoAnswer((_m, buttons) => buttons[3]);
  await uses(2);
  assert.deepEqual([...__externalOpens()], []);
  assert.equal(gs(RATE_DISMISSED_KEY), true);
  await uses(20);
  assert.equal(toasts(), 1);
});

test("a dismissal survives a new window or update: a fresh read of the same state never prompts", async () => {
  __setInfoAnswer((_m, buttons) => buttons[3]);
  await uses(2);
  // A restart reads the same globalState through a new call chain; nothing is in memory.
  __resetInfo();
  await uses(15);
  assert.equal(toasts(), 0);
});

for (const [label, answer] of [["Not now", 2], ["closing the toast", -1]] as const) {
  test(`${label} brings the prompt back on the 10th following use, not before`, async () => {
    __setInfoAnswer((_m, buttons) => (answer < 0 ? undefined : buttons[answer]));
    await uses(2);
    assert.equal(gs(RATE_DEFERRED_KEY), 1);
    assert.equal(gs(RATE_USE_COUNT_KEY), 2);
    await uses(9);
    assert.equal(toasts(), 1, "no prompt during the next 9 uses");
    await use();
    assert.equal(toasts(), 2, "the 10th following use prompts again");
  });
}

test("a use made while the toast is open shows no second toast and is not counted", async () => {
  let answer: (choice: string | undefined) => void = () => undefined;
  const pending = new Promise<string | undefined>((resolve) => (answer = resolve));
  // The stub's answer type is synchronous; a pending promise models a toast left open.
  __setInfoAnswer((() => pending) as unknown as Parameters<typeof __setInfoAnswer>[0]);
  await use();
  const open = use();
  // Wait for the toast itself, not for a number of event-loop turns.
  await settle(() => toasts() === 1);
  await use();
  assert.equal(toasts(), 1, "no second toast while the first is open");
  assert.equal(gs(RATE_USE_COUNT_KEY), 2, "the use during the open toast was not counted");
  answer(undefined);
  await open;
  assert.equal(gs(RATE_DEFERRED_KEY), 1);
});

test("a user who dismissed the old prompt is never prompted and nothing is counted", async () => {
  await context.globalState.update(LEGACY_DISMISSED_KEY, true);
  await uses(20);
  assert.equal(toasts(), 0);
  assert.equal(gs(RATE_USE_COUNT_KEY), undefined);
});

test("a user who put off the old prompt starts one deferral in: the next prompt is the 10th use", async () => {
  await context.globalState.update(LEGACY_NEXT_PROMPT_AT_KEY, 25);
  await uses(9);
  assert.equal(toasts(), 0);
  assert.equal(gs(RATE_DEFERRED_KEY), 1);
  await use();
  assert.equal(toasts(), 1);
});

test("a failure while counting is logged, releases the guard, and the next use still counts", async () => {
  type Writable = { update(key: string, value: unknown): Thenable<void> };
  const memento = context.globalState as unknown as Writable;
  const real = memento.update.bind(memento);
  let failNext = true;
  memento.update = (key: string, value: unknown): Thenable<void> => {
    if (failNext) {
      failNext = false;
      return Promise.reject(new Error("disk full"));
    }
    return real(key, value);
  };
  await assert.doesNotReject(use());
  assert.deepEqual((getOutputChannel() as unknown as FakeOutputChannel).lines, ["[ratePrompt] failed: disk full"]);
  await use();
  assert.equal(gs(RATE_USE_COUNT_KEY), 1);
});
