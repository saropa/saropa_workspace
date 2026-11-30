// Locale selection in i18n/l10n.ts. Catalogs are throwaway fixtures with fake values in a
// temp folder; no real translation is involved.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import en from "../i18n/locales/en.json";
import { l10n, setLocale } from "../i18n/l10n";

// Two real keys: one the fixtures translate, one they leave to the English fallback.
const KEY = "pin.added";
const OTHER = "pin.removed";
const ENGLISH = l10n(KEY, { name: "x" });
const made: string[] = [];

// A fresh locales folder holding the given files; strings are written raw (for bad JSON).
function localesDir(files: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l10n-"));
  made.push(dir);
  for (const [name, body] of Object.entries(files)) {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    fs.writeFileSync(path.join(dir, `${name}.json`), text, "utf8");
  }
  return dir;
}

// The selection is module state, so each test hands English back and removes its folders.
afterEach(() => {
  setLocale(undefined, "");
  for (const dir of made.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("uses the full locale ahead of the base language, ignoring tag case", () => {
  const dir = localesDir({
    "zz-yy": { [KEY]: "FULL {name}" },
    zz: { [KEY]: "BASE {name}" },
  });
  setLocale("zz-YY", dir);
  assert.equal(l10n(KEY, { name: "x" }), "FULL x");
});

test("falls back to the base language when the full locale has no catalog", () => {
  setLocale("zz-yy", localesDir({ zz: { [KEY]: "BASE {name}" } }));
  assert.equal(l10n(KEY, { name: "x" }), "BASE x");
});

test("Traditional Chinese never falls back to the Simplified base catalog", () => {
  const dir = localesDir({ zh: { [KEY]: "BASE {name}" } });
  for (const language of ["zh-TW", "zh-hk", "zh-mo", "zh-hant", "zh-hant-tw"]) {
    setLocale(language, dir);
    assert.equal(l10n(KEY, { name: "x" }), ENGLISH, language);
  }
  // Its own catalog still applies, and Simplified regions keep the base fallback.
  setLocale("zh-tw", localesDir({ "zh-tw": { [KEY]: "FULL {name}" } }));
  assert.equal(l10n(KEY, { name: "x" }), "FULL x");
  setLocale("zh-cn", dir);
  assert.equal(l10n(KEY, { name: "x" }), "BASE x");
});

test("falls back to English per key for missing, empty and non-string values", () => {
  for (const other of [undefined, "", 7, null, { nested: "no" }]) {
    setLocale("zz", localesDir({ zz: { [KEY]: "BASE {name}", [OTHER]: other } }));
    assert.equal(l10n(KEY, { name: "x" }), "BASE x");
    assert.equal(l10n(OTHER), en[OTHER]);
  }
});

test("returns to English when the language has no catalog or no folder exists", () => {
  const dir = localesDir({ zz: { [KEY]: "BASE {name}" } });
  const cases: [string | undefined, string][] = [
    ["qq", dir],
    ["en", dir],
    [undefined, dir],
    ["zz", path.join(dir, "absent")],
  ];
  for (const [language, folder] of cases) {
    // Select the fixture first so each case proves the previous choice is dropped.
    setLocale("zz", dir);
    setLocale(language, folder);
    assert.equal(l10n(KEY, { name: "x" }), ENGLISH);
  }
});

test("a malformed catalog is skipped without throwing", (t) => {
  // Silences the expected diagnostics and lets the test confirm they were emitted.
  const warn = t.mock.method(console, "warn", () => {});
  const broken = ["{ not json", "[1,2]", "null", '"text"'];
  for (const bad of broken) {
    assert.doesNotThrow(() => setLocale("zz", localesDir({ zz: bad })));
    assert.equal(l10n(KEY, { name: "x" }), ENGLISH);
    // A broken full-locale file still lets a good base catalog apply.
    setLocale("zz-yy", localesDir({ "zz-yy": bad, zz: { [KEY]: "BASE {name}" } }));
    assert.equal(l10n(KEY, { name: "x" }), "BASE x");
  }
  // One diagnostic per rejected file read.
  assert.equal(warn.mock.callCount(), broken.length * 2);
});
