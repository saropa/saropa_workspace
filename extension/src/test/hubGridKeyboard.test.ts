// Tests for the HubGrid page script's keyboard and screen-reader behavior. The inlined
// script is executed as shipped against a small DOM double that implements only what it
// touches, so selection, focus and key routing are checked without a browser.

import { test } from "node:test";
import assert from "node:assert/strict";
import { HUBGRID_SCRIPT } from "../views/hubGridAssets";
import { renderHubGridShell } from "../views/hubGridShell";

class FakeEl {
  id = "";
  className = "";
  title = "";
  textContent = "";
  children: FakeEl[] = [];
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, (e: unknown) => void>();

  constructor(readonly tag: string, private readonly doc: FakeDocument) {}

  readonly classList = {
    contains: (name: string): boolean => this.className.split(" ").includes(name),
    toggle: (name: string, force: boolean): void => {
      const names = this.className.split(" ").filter((n) => n && n !== name);
      this.className = (force ? [...names, name] : names).join(" ");
    },
  };
  // Stands in for a <template>'s content, which the row builder clones its icon from.
  readonly content = { firstElementChild: { cloneNode: (): FakeEl => new FakeEl("svg", this.doc) } };

  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  appendChild(child: FakeEl): FakeEl { this.children.push(child); return child; }
  replaceChildren(): void { this.children = []; }
  addEventListener(type: string, fn: (e: unknown) => void): void { this.listeners.set(type, fn); }
  click(): void { this.listeners.get("click")?.({ stopPropagation: () => undefined }); }
  focus(): void { this.doc.activeElement = this; }
  scrollIntoView(): void {}
  // The script asks only "is this target a control", so the tag alone answers it.
  closest(selector: string): FakeEl | null { return selector.split(", ").includes(this.tag) ? this : null; }
  all(): FakeEl[] { return [this, ...this.children.flatMap((c) => c.all())]; }
}

class FakeDocument {
  private readonly byId = new Map<string, FakeEl>();
  readonly body = new FakeEl("body", this);
  activeElement: FakeEl = this.body;

  getElementById(id: string): FakeEl {
    let found = this.byId.get(id);
    if (!found) {
      found = new FakeEl(id === "grid" ? "table" : "div", this);
      this.byId.set(id, found);
    }
    return found;
  }
  createElement(tag: string): FakeEl { return new FakeEl(tag, this); }
  createTextNode(text: string): FakeEl {
    const node = new FakeEl("#text", this);
    node.textContent = text;
    return node;
  }
  hasFocus(): boolean { return true; }
  querySelectorAll(): FakeEl[] {
    return [...this.byId.values()].flatMap((e) => e.all()).filter((e) => e.getAttribute("data-focus-key") !== null);
  }
}

interface Row { watchId: string; itemKey: string; repo: string; number: number; title: string; kind: string; labels: string[]; updatedAt: string; unseen: boolean }

const row = (n: number): Row => ({
  watchId: "r1", itemKey: `issue:${n}`, repo: "o/r", number: n, title: `Item ${n}`,
  kind: "issue", labels: [], updatedAt: "2026-01-01T00:00:00Z", unseen: false,
});

// Every localized template reads as an empty string: these tests assert no wording.
const STRINGS = new Proxy({}, { get: () => "" });

// Runs the page script against a fresh document and returns handles to drive it.
function boot() {
  const doc = new FakeDocument();
  const handlers = new Map<string, (e: unknown) => void>();
  const posted: Array<{ type: string; itemKey?: string }> = [];
  const win = { addEventListener: (type: string, fn: (e: unknown) => void) => handlers.set(type, fn) };
  const api = () => ({ postMessage: (m: { type: string; itemKey?: string }) => posted.push(m) });
  new Function("STRINGS", "document", "window", "acquireVsCodeApi", HUBGRID_SCRIPT)(STRINGS, doc, win, api);
  const rows = (): FakeEl[] => doc.getElementById("rows").children;
  return {
    doc,
    grid: doc.getElementById("grid"),
    posted,
    load: (items: Row[]): void => handlers.get("message")?.({ data: { type: "load", repos: ["o/r"], unpolled: [], rows: items, banners: [] } }),
    key: (key: string, extra: Record<string, unknown> = {}): void =>
      handlers.get("keydown")?.({ key, target: doc.activeElement, preventDefault: () => undefined, ...extra }),
    selected: (): string[] => rows().filter((r) => r.getAttribute("aria-selected") === "true").map((r) => r.id),
    // The Copy button is the only focus-keyed element inside a row.
    copyButton: (index: number): FakeEl => {
      const button = rows()[index]?.all().find((e) => e.getAttribute("data-focus-key") !== null);
      assert.ok(button, "the row has a copy button");
      return button;
    },
  };
}

test("the shell makes the grid itself focusable", () => {
  assert.match(renderHubGridShell(), /<table id="grid" role="grid" tabindex="0"/);
});

test("a load selects the first row and points the grid at it", () => {
  const page = boot();
  page.load([row(2), row(1)]);
  assert.deepEqual(page.selected(), ["row-r1-issue_2"]);
  assert.equal(page.grid.getAttribute("aria-activedescendant"), "row-r1-issue_2");
});

test("j, k and the arrows move the selection and focus the grid; Enter opens the row", () => {
  const page = boot();
  page.load([row(2), row(1)]);
  page.key("j");
  assert.equal(page.doc.activeElement, page.grid);
  assert.deepEqual(page.selected(), ["row-r1-issue_1"]);
  assert.equal(page.grid.getAttribute("aria-activedescendant"), "row-r1-issue_1");
  page.key("ArrowUp");
  page.key("ArrowDown");
  page.key("k");
  assert.deepEqual(page.selected(), ["row-r1-issue_2"]);
  page.key("Enter");
  assert.equal(page.posted.at(-1)?.type, "open");
  assert.equal(page.posted.at(-1)?.itemKey, "issue:2");
});

test("keys aimed at a button or input, and modifier chords, are left alone", () => {
  const page = boot();
  page.load([row(2), row(1)]);
  const before = page.posted.length;
  for (const tag of ["button", "input"]) {
    const target = page.doc.createElement(tag);
    page.key("j", { target });
    page.key("Enter", { target });
  }
  page.key("j", { ctrlKey: true });
  assert.deepEqual(page.selected(), ["row-r1-issue_2"]);
  assert.equal(page.posted.length, before);
});

test("a repaint keeps the same item selected when newer items arrive above it", () => {
  const page = boot();
  page.load([row(2), row(1)]);
  page.key("j");
  page.load([row(3), row(2), row(1)]);
  assert.deepEqual(page.selected(), ["row-r1-issue_1"]);
  assert.equal(page.doc.activeElement, page.grid);
});

test("a repaint returns focus to the rebuilt copy button, or to the grid if its row is gone", () => {
  const page = boot();
  page.load([row(2), row(1)]);
  const old = page.copyButton(1);
  old.focus();
  page.load([row(2), row(1)]);
  assert.notEqual(page.doc.activeElement, old);
  assert.equal(page.doc.activeElement, page.copyButton(1));
  page.load([row(2)]);
  assert.equal(page.doc.activeElement, page.grid);
});
