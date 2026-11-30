// Pure logic for finding a shortcut's moved file: the search glob, the exclude list,
// path formatting and candidate ranking. No `vscode` import, so every rule here is
// unit-testable as plain Node.

// Folders a moved source file is never searched in: dependencies, version control and
// build output would offer stale generated copies as the "new location".
const EXCLUDED_DIRS: readonly string[] = [
  "node_modules",
  ".git",
  "build",
  "dist",
  "out",
  "target",
  "coverage",
  ".dart_tool",
  ".next",
  ".venv",
  "venv",
  "__pycache__",
];

/**
 * The folders to skip for a file that used to live at `oldPath`. A folder the old path
 * already ran through is not skipped: a file kept under "build" or "out" on purpose
 * would otherwise be unfindable after moving within it.
 */
export function excludedDirsFor(oldPath: string, ignoreCase: boolean): readonly string[] {
  const used = dirSegments(oldPath, ignoreCase);
  return EXCLUDED_DIRS.filter((dir) => !used.includes(dir));
}

/**
 * The exclude glob handed to the file search; null excludes nothing at all. An explicit
 * glob (or null) replaces the editor's default excludes, and findFiles does not consult
 * `search.exclude`: the list above is the only filter, so a folder hidden from text
 * search can still hold the moved file.
 */
export function excludeGlob(dirs: readonly string[]): string | null {
  if (dirs.length === 0) {
    return null;
  }
  // A one-item brace group is not reliably expanded, so a lone name is written plain.
  return dirs.length === 1 ? `**/${dirs[0]}/**` : `**/{${dirs.join(",")}}/**`;
}

/**
 * A glob matching a file of this name at any depth. Glob metacharacters become `?`
 * (one arbitrary character) rather than being backslash-escaped: editor globs have no
 * backslash escape, so an unneutralized `[id].tsx` would be read as a character class
 * and never match itself. The slightly wider match is narrowed by `isSameFileName`.
 * On a case-insensitive filesystem each letter becomes a two-case class, because the
 * editor's glob matching does not promise to ignore case on its own.
 */
export function fileNameGlob(fileName: string, ignoreCase: boolean): string {
  const body = Array.from(fileName, (ch) => {
    if ("*?[]{}".includes(ch)) {
      return "?";
    }
    const lower = ch.toLowerCase();
    const upper = ch.toUpperCase();
    // Only single-unit case pairs fit in a class; anything else stays literal.
    return ignoreCase && lower !== upper && lower.length === 1 && upper.length === 1
      ? `[${lower}${upper}]`
      : ch;
  }).join("");
  return `**/${body}`;
}

// Comparison form of one path or name; never shown or stored.
function fold(value: string, ignoreCase: boolean): string {
  return ignoreCase ? value.toLowerCase() : value;
}

/** Exact file-name equality, the check that narrows the wider glob match. */
export function isSameFileName(a: string, b: string, ignoreCase: boolean): boolean {
  return fold(a, ignoreCase) === fold(b, ignoreCase);
}

/** Forward-slash form of a path, the style project shortcuts are stored in. */
export function toPosixPath(value: string): string {
  return value.replace(/\\/g, "/");
}

/** Whether a folder-relative path runs through an excluded folder. */
export function isExcludedPath(
  relativePath: string,
  excluded: readonly string[] = EXCLUDED_DIRS
): boolean {
  // The last segment is the file itself: a file literally named "build" is not excluded.
  const dirs = toPosixPath(relativePath).split("/").slice(0, -1);
  return dirs.some((segment) => excluded.includes(segment));
}

// Directory segments of a path (the file name dropped), folded for comparison.
function dirSegments(value: string, ignoreCase: boolean): string[] {
  return fold(toPosixPath(value), ignoreCase).split("/").filter(Boolean).slice(0, -1);
}

// How many folder steps separate two directories, and how long their shared lead is.
function closeness(from: string[], to: string[]): { steps: number; shared: number } {
  let shared = 0;
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) {
    shared++;
  }
  return { steps: from.length - shared + (to.length - shared), shared };
}

/**
 * Orders candidate paths nearest-first to the old path: fewest folder steps, then the
 * longest shared leading folders, then alphabetically so equal candidates never shuffle.
 * `pathOf` must give a path in the same form (relative or absolute) as `oldPath`.
 */
export function rankByCloseness<T>(
  oldPath: string,
  candidates: readonly T[],
  pathOf: (candidate: T) => string,
  ignoreCase: boolean
): T[] {
  const from = dirSegments(oldPath, ignoreCase);
  const score = (c: T): { steps: number; shared: number } =>
    closeness(from, dirSegments(pathOf(c), ignoreCase));
  return [...candidates].sort((a, b) => {
    const x = score(a);
    const y = score(b);
    return x.steps - y.steps || y.shared - x.shared || pathOf(a).localeCompare(pathOf(b));
  });
}
