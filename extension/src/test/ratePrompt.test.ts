// The one-time rating prompt, driven against the vscode stub and an in-memory
// globalState: shown once with the flag saved before the toast, the 2.13.0 dismissed
// flag respected, each button's store URL, and a failure that never throws.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type * as vscode from "vscode";
import { __infoCalls, __setInfoAnswer, __resetInfo, __externalOpens, __resetEnv } from "./_stub/vscode";
import type { FakeOutputChannel } from "./_stub/vscodeOutput";
import { fakeContext } from "./_stub/context";
import { getOutputChannel } from "../exec/terminalRunner";
import {
  maybePromptForRating,
  RATE_PROMPT_SHOWN_KEY,
  RATE_PROMPT_DISMISSED_KEY,
} from "../activation/ratePrompt";

// Written out in full, so a catalog or URL change that drifts from the approved text fails here.
const MESSAGE =
  "Finding Saropa Workspace helpful? A quick rating or review helps other developers find it, " +
  "and it really motivates the people building it. Every one counts!";
const MARKETPLACE = "Rate on Marketplace";
const OPEN_VSX = "Rate on Open VSX";

let context: vscode.ExtensionContext;

/** A fake context carrying the manifest fields the prompt reads. */
function contextWithManifest(): vscode.ExtensionContext {
  return Object.assign(fakeContext(), {
    extension: { packageJSON: { displayName: "Saropa Workspace", publisher: "saropa", name: "saropa-workspace" } },
  });
}

beforeEach(() => {
  context = contextWithManifest();
  __resetInfo();
  __resetEnv();
});

afterEach(() => {
  __resetInfo();
  __resetEnv();
});

test("shows the message once, with the shown flag saved before the toast opens", async () => {
  let flagWhenShown: unknown;
  __setInfoAnswer(() => {
    flagWhenShown = context.globalState.get(RATE_PROMPT_SHOWN_KEY);
    return undefined;
  });
  await maybePromptForRating(context);
  await maybePromptForRating(context);

  assert.deepEqual(__infoCalls().map((c) => [c.message, c.buttons]), [[MESSAGE, [MARKETPLACE, OPEN_VSX]]]);
  assert.equal(flagWhenShown, true);
  assert.deepEqual(__externalOpens(), [], "closing the toast opens nothing");
});

test("a user who answered the 2.13.0 prompt is never asked", async () => {
  await context.globalState.update(RATE_PROMPT_DISMISSED_KEY, true);
  await maybePromptForRating(context);
  assert.equal(__infoCalls().length, 0);
});

test("each button opens that store's review page for this extension", async () => {
  const cases: Array<[string, string]> = [
    [MARKETPLACE, "https://marketplace.visualstudio.com/items?itemName=saropa.saropa-workspace&ssr=false#review-details"],
    [OPEN_VSX, "https://open-vsx.org/extension/saropa/saropa-workspace/reviews"],
  ];
  for (const [button, url] of cases) {
    context = contextWithManifest();
    __resetEnv();
    __setInfoAnswer(() => button);
    await maybePromptForRating(context);
    assert.deepEqual(__externalOpens(), [url], button);
  }
});

test("a failure is logged and never throws", async () => {
  const channel = getOutputChannel() as unknown as FakeOutputChannel;
  channel.clear();
  const failing = Object.assign(contextWithManifest(), {
    globalState: { get: () => undefined, update: () => Promise.reject(new Error("disk full")) },
  });
  await assert.doesNotReject(maybePromptForRating(failing));
  assert.equal(__infoCalls().length, 0);
  assert.ok(channel.lines.some((line) => line.includes("[ratePrompt] failed: disk full")));
});
