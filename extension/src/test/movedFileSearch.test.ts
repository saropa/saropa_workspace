// Tests for the pure moved-file logic: search glob, exclusions, path form and ranking.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  excludeGlob,
  excludedDirsFor,
  fileNameGlob,
  isExcludedPath,
  isSameFileName,
  rankByCloseness,
  toPosixPath,
} from "../utils/movedFileSearch";
import { globToRegExp } from "./_stub/vscodeFind";

test("a plain name searches every depth", () => {
  assert.equal(fileNameGlob("a.py", false), "**/a.py");
});

test("glob metacharacters never reach the pattern as syntax", () => {
  assert.equal(fileNameGlob("[id]{x}*?.ts", false), "**/?id??x???.ts");
  assert.equal(globToRegExp(fileNameGlob("[id].tsx", false)).test("pages/[id].tsx"), true);
});

test("a case-insensitive search matches either case of each letter", () => {
  assert.equal(fileNameGlob("a1.B", true), "**/[aA]1.[bB]");
  assert.equal(globToRegExp(fileNameGlob("run.sh", true)).test("x/Run.SH"), true);
  assert.equal(isSameFileName("Run.SH", "run.sh", true), true);
  assert.equal(isSameFileName("Run.SH", "run.sh", false), false);
});

test("dependency, version control and build folders are excluded, a file of that name is not", () => {
  assert.equal(isExcludedPath("node_modules/a/x.js"), true);
  assert.equal(isExcludedPath("app\\build\\x.js"), true);
  assert.equal(isExcludedPath(".git/x"), true);
  assert.equal(isExcludedPath("scripts/build"), false);
  assert.equal(isExcludedPath("scripts/media/x.py"), false);
});

test("stored paths use forward slashes", () => {
  assert.equal(toPosixPath("scripts\\media\\x.py"), "scripts/media/x.py");
});

test("candidates are ordered nearest the old location first", () => {
  const ranked = rankByCloseness(
    "scripts/screencap.py",
    ["zeta/a/screencap.py", "other/screencap.py", "scripts/media/screencap.py", "screencap.py"],
    (c) => c,
    false
  );
  // One step each for the child folder and the root; the shared "scripts" lead wins.
  assert.deepEqual(ranked, [
    "scripts/media/screencap.py",
    "screencap.py",
    "other/screencap.py",
    "zeta/a/screencap.py",
  ]);
});

test("ranking follows the filesystem's case rule", () => {
  const ranked = rankByCloseness("Lib/x.ts", ["abc/x.ts", "lib/sub/x.ts"], (c) => c, true);
  assert.equal(ranked[0], "lib/sub/x.ts");
});

test("a folder the old path ran through is searched, the rest stay excluded", () => {
  const dirs = excludedDirsFor("Build/gen/x.ts", true);
  assert.equal(dirs.includes("build"), false);
  assert.equal(dirs.includes("dist"), true);
  assert.equal(isExcludedPath("build/new/x.ts", dirs), false);
  assert.equal(isExcludedPath("dist/x.ts", dirs), true);
  // A file merely named like an excluded folder does not lift the exclusion.
  assert.equal(excludedDirsFor("scripts/out", false).includes("out"), true);
});

test("the exclude glob handles several, one and no folders", () => {
  assert.equal(excludeGlob(["a", "b"]), "**/{a,b}/**");
  assert.equal(excludeGlob(["a"]), "**/a/**");
  assert.equal(excludeGlob([]), null);
});
