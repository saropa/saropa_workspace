// Code health for the board: lint and test evidence. Pure; the VS Code layer supplies the
// recorded shortcut runs and the text of the Saropa Lints file. Evidence is never assumed:
// a result that is stale, partial, from a run with no exit code, or absent counts as
// missing, and a missing result keeps the light at UNVERIFIED.

import type { EvidenceFeed, EvidenceRead, FeedNote } from "./recipeEvidence";
import { Signal, signalsOf } from "./reportSignals";

// Per-project rule that names which shortcuts count as the test run and the lint run, so
// health reads their recorded results instead of guessing which command is which.
export interface HealthConfig {
  // Shortcuts (id or name) whose background run is the project's test run, and its lint run.
  tests?: string[];
  lint?: string[];
  // Saropa Lints violations file, relative to the project. Used when it exists.
  lintFile?: string;
  // False for a project with no tests (documentation only, database scripts) or no lint.
  testsApply?: boolean;
  lintApplies?: boolean;
  // A result older than this many days counts as missing. Default 7.
  staleDays?: number;
}

// Where the Saropa Lints violations file is looked for when a project names none.
export const DEFAULT_LINT_FILE = "reports/.saropa_lints/violations.json";
const DEFAULT_STALE_DAYS = 7;
// Below this share of expected files analyzed, a lint file is a partial sweep (the same
// gate the Workspace's Lints health score uses).
const MIN_COVERAGE = 0.15;

// One recorded background run of a configured shortcut.
export interface RunRecord {
  // Shortcut that produced the run; a record whose shortcut is no longer configured is ignored.
  pinId?: string;
  name: string;
  outcome: "success" | "failure";
  exitCode: number | null;
  endedAt: number;
  // Tally parsed from the run's output, when it had a recognised summary line.
  run?: number;
  failed?: number;
}

// The last recorded lint run and test run of a project.
export interface RecordedRuns {
  tests?: RunRecord;
  lint?: RunRecord;
}

// The stored record of runs, per project.
export interface HealthFile {
  version: 1;
  projects: Record<string, RecordedRuns>;
  // Last run time handled per shortcut id, so a run is recorded once.
  seen: Record<string, number>;
}

// The counts read from a trusted lint file, and when they were taken.
export interface LintResult {
  errors: number;
  warnings: number;
  info: number;
  takenAt: number;
}

// The outcome of reading a lint file: the result, or why it cannot be trusted.
export type LintRead = { ok: true; result: LintResult } | { ok: false; why: "unreadable" | "empty" | "partial" };

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function stamp(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) {
    return v < 1e12 ? v * 1000 : v;
  }
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : t;
  }
  return undefined;
}

// Reads a Saropa Lints violations file. The time is the file's own timestamp when it has
// one, else the file's modified time.
export function parseLintsFile(text: string, mtimeMs: number): LintRead {
  let data: { summary?: Record<string, unknown>; timestamp?: unknown; generatedAt?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, why: "unreadable" };
  }
  const s = data?.summary;
  if (!s || typeof s !== "object") {
    return { ok: false, why: "unreadable" };
  }
  const analyzed = num(s.filesAnalyzed);
  if (analyzed === 0) {
    return { ok: false, why: "empty" };
  }
  const expected = num(s.filesExpected);
  if (expected > 0 && analyzed < expected * MIN_COVERAGE) {
    return { ok: false, why: "partial" };
  }
  const counts = ((s.byImpact ?? s.bySeverity ?? {}) as Record<string, unknown>) ?? {};
  // Without an error count the file says nothing about errors: not a pass.
  if (typeof counts.error !== "number") {
    return { ok: false, why: "unreadable" };
  }
  return {
    ok: true,
    result: {
      errors: num(counts.error),
      warnings: num(counts.warning),
      info: num(counts.info),
      takenAt: stamp(data.timestamp) ?? stamp(data.generatedAt) ?? stamp(s.timestamp) ?? mtimeMs,
    },
  };
}

// The number of tests run and failed, from the summary line of common runners. Undefined
// when the output has none: the board then knows only the exit code.
export function parseTestTally(output: string): { run: number; failed: number } | undefined {
  // eslint-disable-next-line no-control-regex -- ESC is what starts the ANSI color codes being stripped
  const text = output.replace(/\x1b\[[0-9;]*m/g, "");
  // node:test
  const nt = /^(?:# |ℹ )tests (\d+)[\s\S]*?^(?:# |ℹ )fail (\d+)/m.exec(text);
  if (nt) {
    return { run: Number(nt[1]), failed: Number(nt[2]) };
  }
  // Jest
  const jest = /^Tests:\s+(.*?)(\d+) total/m.exec(text);
  if (jest) {
    const failed = /(\d+) failed/.exec(jest[1]);
    const skipped = /(\d+) skipped/.exec(jest[1]);
    return { run: Number(jest[2]) - Number(skipped?.[1] ?? 0), failed: failed ? Number(failed[1]) : 0 };
  }
  // Dart and Flutter: the last "+N -M" progress line
  const dart = [...text.matchAll(/^(?:\d+:\d+ )?\+(\d+)(?: ~\d+)?(?: -(\d+))?: /gm)].pop();
  if (dart) {
    const failed = Number(dart[2] ?? 0);
    return { run: Number(dart[1]) + failed, failed };
  }
  // pytest
  const py = /^=+ (.*) in [\d.]+s/m.exec(text);
  if (py && /\b(?:passed|failed|errors?)\b/.test(py[1])) {
    const n = (w: string): number => Number(new RegExp(`(\\d+) ${w}`).exec(py[1])?.[1] ?? 0);
    const failed = n("failed") + n("errors?");
    return { run: failed + n("passed"), failed };
  }
  // mocha
  const passing = /(\d+) passing/.exec(text);
  if (passing) {
    const failing = /(\d+) failing/.exec(text);
    return { run: Number(passing[1]) + Number(failing?.[1] ?? 0), failed: Number(failing?.[1] ?? 0) };
  }
  return undefined;
}

// One kind of evidence: failing, passing, missing, or not applicable to the project.
export type Evidence = "failing" | "passing" | "missing" | "na";

// The lint and test evidence of one project, with a detail line for each.
export interface ProjectHealth {
  lint: Evidence;
  tests: Evidence;
  lintDetail: string;
  testsDetail: string;
  // True when both kinds of evidence are present and clean. Missing evidence is a note, not a reason for amber.
  clean: boolean;
  // Build evidence, set only when a daily build report was found. It can make the row worse
  // (failing) and is never required for GO.
  build?: Evidence;
  buildDetail?: string;
  // Dependency evidence from the daily dependency report, set only when one was found. Like
  // build, it can make the row worse (vulnerable or discontinued packages) and is never required for GO.
  deps?: Evidence;
  depsDetail?: string;
  // Notes from the other daily reports (review queue, uncommitted files, checks, Tidy and
  // since-you-looked feeds). They never change a light.
  signals?: Signal[];
  // What the daily report job for each row is doing, set by the host.
  feeds?: Partial<Record<"build" | "lint" | "tests", FeedNote>>;
}

// The newest daily report read for each row; absent when there is none to read.
export type FeedReports = Partial<Record<EvidenceFeed, EvidenceRead>>;

// Failing first when two pieces of evidence share a time, so a tie is never read as a pass.
function newestFirst(x: { at: number; e: Evidence }, y: { at: number; e: Evidence }): number {
  return y.at - x.at || Number(y.e === "failing") - Number(x.e === "failing");
}

function ago(ms: number): string {
  const d = Math.floor(ms / 86400000);
  return d >= 1 ? `${d} d ago` : `${Math.max(1, Math.floor(ms / 3600000))} h ago`;
}

// The lint verdict: the Lints file and the lint shortcut's last run. The newer fresh one
// decides; a file dated in the future is not evidence.
function lintEvidence(cfg: HealthConfig | undefined, runs: RecordedRuns | undefined, lintFile: LintRead | undefined, now: number, staleMs: number, report?: EvidenceRead): { lint: Evidence; lintDetail: string } {
  if (cfg?.lintApplies === false) {
    return { lint: "na", lintDetail: "No lint for this project" };
  }
  let lintDetail = "No trusted lint result";
  const cands: Array<{ at: number; e: Evidence; detail: string }> = [];
  if (lintFile?.ok) {
    const r = lintFile.result;
    if (r.takenAt > now + 86400000) {
      lintDetail = "Lints file is dated in the future";
    } else if (now - r.takenAt > staleMs) {
      lintDetail = `Lints file is stale (${ago(now - r.takenAt)})`;
    } else {
      cands.push({ at: r.takenAt, e: r.errors > 0 ? "failing" : "passing", detail: `${r.errors} errors, ${r.warnings} warnings, ${r.info} info (${ago(now - r.takenAt)})` });
    }
  } else if (lintFile && !lintFile.ok) {
    lintDetail = `Lints file not trusted: ${lintFile.why}`;
  }
  if (runs?.lint) {
    const r = runs.lint;
    if (now - r.endedAt > staleMs) {
      lintDetail = `Lint run is stale (${ago(now - r.endedAt)})`;
    } else {
      cands.push({ at: r.endedAt, e: r.outcome === "failure" ? "failing" : "passing", detail: `${r.name}: exit ${r.exitCode} (${ago(now - r.endedAt)})` });
    }
  }
  if (report?.ok) {
    cands.push({ at: report.at, e: report.result === "fail" ? "failing" : "passing", detail: report.detail });
  } else if (report && report.why !== "none") {
    lintDetail = cands.length === 0 ? report.detail : lintDetail;
  }
  const newest = cands.sort(newestFirst)[0];
  return newest ? { lint: newest.e, lintDetail: newest.detail } : { lint: "missing", lintDetail };
}

// The test verdict: the last recorded test run and the newest daily report, whichever is newer
// and fresh. A run that ran at least one test is evidence; one that ran none is not.
function testsEvidence(cfg: HealthConfig | undefined, runs: RecordedRuns | undefined, now: number, staleMs: number, report?: EvidenceRead): { tests: Evidence; testsDetail: string } {
  if (cfg?.testsApply === false) {
    return { tests: "na", testsDetail: "No tests for this project" };
  }
  const cands: Array<{ at: number; e: Evidence; detail: string }> = [];
  let testsDetail = "No test run recorded";
  const r = runs?.tests;
  if (r && now - r.endedAt > staleMs) {
    testsDetail = `Test run is stale (${ago(now - r.endedAt)})`;
  } else if (r) {
    const tally = r.run !== undefined ? `${r.run} tests run, ${r.failed ?? 0} failed` : `exit code ${r.exitCode}`;
    // A run that ran no tests is no evidence (a filter that matched nothing).
    const e: Evidence = r.outcome === "failure" || (r.failed ?? 0) > 0 ? "failing" : r.run === 0 ? "missing" : "passing";
    testsDetail = `${r.name}: ${tally} (${ago(now - r.endedAt)})`;
    if (e !== "missing") {
      cands.push({ at: r.endedAt, e, detail: testsDetail });
    }
  }
  if (report?.ok) {
    cands.push({ at: report.at, e: report.result === "fail" ? "failing" : "passing", detail: report.detail });
  } else if (report && report.why !== "none" && cands.length === 0 && !r) {
    testsDetail = report.detail;
  }
  const newest = cands.sort(newestFirst)[0];
  return newest ? { tests: newest.e, testsDetail: newest.detail } : { tests: "missing", testsDetail };
}

// The verdict of one daily report alone (build, dependencies). Nothing is said when no report was found.
function reportEvidence(report: EvidenceRead | undefined): { e: Evidence; detail: string } | undefined {
  if (!report || (!report.ok && report.why === "none")) {
    return undefined;
  }
  return report.ok ? { e: report.result === "fail" ? "failing" : "passing", detail: report.detail } : { e: "missing", detail: report.detail };
}

// Weighs the lint and test evidence against the age limit. Only fresh, clean evidence of both kinds is clean.
// The daily reports can add evidence: a fresh pass counts like any other fresh pass, a fresh
// failure makes the row worse, and a stale or missing report changes nothing. A failing build
// or a dependency report with vulnerable packages stops GO; a missing one never does.
export function evaluateHealth(cfg: HealthConfig | undefined, runs: RecordedRuns | undefined, lintFile: LintRead | undefined, now: number, reports?: FeedReports): ProjectHealth {
  const staleMs = (cfg?.staleDays ?? DEFAULT_STALE_DAYS) * 86400000;
  const { lint, lintDetail } = lintEvidence(cfg, runs, lintFile, now, staleMs, reports?.lint);
  const { tests, testsDetail } = testsEvidence(cfg, runs, now, staleMs, reports?.tests);
  const b = reportEvidence(reports?.build);
  const d = reportEvidence(reports?.deps);
  const ok = (e: Evidence): boolean => e === "passing" || e === "na";
  const health: ProjectHealth = { lint, tests, lintDetail, testsDetail, clean: ok(lint) && ok(tests) && b?.e !== "failing" && d?.e !== "failing" };
  const signals = signalsOf(reports);
  return {
    ...health,
    ...(b ? { build: b.e, buildDetail: b.detail } : {}),
    ...(d ? { deps: d.e, depsDetail: d.detail } : {}),
    ...(signals.length > 0 ? { signals } : {}),
  };
}
