// Behavior tests for the HubGrid page script: the shell is run in the fake DOM and fed
// `load` messages, covering the empty states and the per-row status icon.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runPage, type Page } from "./_stub/fakeDom";
import { renderHubGridShell } from "../views/hubGridShell";
import { l10n } from "../i18n/l10n";

const row = (repo: string, number: number, kind: "issue" | "pr", draft = false) => ({
  watchId: repo, repo, itemKey: `${kind}:${number}`, kind, number, title: `t${number}`,
  labels: [], draft, updatedAt: "2026-01-01T00:00:00Z", unseen: false,
});

const load = (repos: string[], rows: unknown[], unpolled: string[] = []): Page => {
  const page = runPage(renderHubGridShell());
  page.receive({ type: "load", repos, unpolled, rows, banners: [] });
  return page;
};

// Filter buttons are rebuilt on every render, so they are looked up by label each time.
const filterTo = (page: Page, label: string): void => {
  const button = page.all("#filters button").find((b) => b.textContent === label);
  assert.ok(button, `a ${label} filter exists`);
  page.click(button);
};

const emptyText = (page: Page): string => page.one("#empty div").textContent;

// The button must be present and must post the id-free add-watch message.
const assertAddButton = (page: Page): void => {
  const add = page.one("#empty button");
  assert.equal(add.textContent, l10n("hubGrid.addWatch"));
  page.takePosted();
  page.click(add);
  assert.deepEqual(page.takePosted(), [{ type: "addWatch" }]);
};

test("no watches shows the empty message with the add button", () => {
  const page = load([], []);
  assert.equal(emptyText(page), l10n("hubGrid.empty"));
  assertAddButton(page);
});

test("watched repos with empty caches show the same message and button, before or after a poll", () => {
  for (const unpolled of [["o/a"], []]) {
    const page = load(["o/a"], [], unpolled);
    assert.equal(emptyText(page), l10n("hubGrid.empty"));
    assertAddButton(page);
    filterTo(page, "o/a");
    assert.equal(emptyText(page), l10n("hubGrid.empty"));
    assertAddButton(page);
  }
});

test("a polled repo with nothing open, beside one with rows, gets the single-repo message", () => {
  const page = load(["o/a", "o/b"], [row("o/a", 1, "issue")]);
  filterTo(page, "o/b");
  assert.equal(emptyText(page), l10n("hubGrid.emptyFiltered"));
  assert.equal(page.all("#empty button").length, 0);
});

test("a repo not yet polled is not reported as having nothing open", () => {
  const page = load(["o/a", "o/b"], [row("o/a", 1, "issue")], ["o/b"]);
  filterTo(page, "o/b");
  assert.equal(emptyText(page), l10n("hubGrid.notPolled"));
  assert.equal(page.all("#empty button").length, 0);
});

test("each row has a hidden-from-assistive-tech status icon beside its text label", () => {
  const page = load(["o/a"], [row("o/a", 1, "issue"), row("o/a", 2, "pr"), row("o/a", 3, "pr", true)]);
  const kinds = page.all("#rows .kind");
  assert.deepEqual(
    kinds.map((k) => k.textContent),
    [l10n("hubGrid.kindIssue"), l10n("hubGrid.kindPr"), l10n("hubGrid.kindDraft")]
  );
  const shapes = kinds.map((k) => {
    const svg = k.querySelector("svg");
    assert.ok(svg, "the row has an icon");
    assert.equal(svg.getAttribute("aria-hidden"), "true");
    return svg.innerHTML;
  });
  assert.equal(new Set(shapes).size, 3, "issue, PR and draft PR icons differ");
});
