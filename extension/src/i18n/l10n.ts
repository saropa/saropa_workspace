import * as fs from "node:fs";
import * as path from "node:path";
import en from "./locales/en.json";

// Runtime (not-manifest) user-facing strings. The manifest uses VS Code's NLS
// %key% pipeline (package.nls.json); these are strings shown from code at run
// time. English is the source catalog and is bundled. Other locales are sibling
// JSON files, shipped beside the bundle and read from disk by setLocale(). No
// "vscode" import here: the display language and folder are passed in, so the many
// pure modules that import this one stay plain Node modules.

type Catalog = Record<string, string>;

const english: Catalog = en as Catalog;

// The active translation, empty while the UI is English. A Map so a key such as
// "constructor" can never resolve to an inherited object member.
let translated: ReadonlyMap<string, string> = new Map();

// Read one catalog file, or undefined when it cannot be used. Never throws: a bad
// translation must cost the translation, not the activation that loads it.
function readCatalog(file: string): ReadonlyMap<string, string> | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      console.warn(`[saropaWorkspace] ignored locale catalog (not a JSON object): ${file}`);
      return undefined;
    }
    // Non-string and empty values are dropped so those keys fall back to English
    // instead of rendering blank or breaking the token interpolation.
    return new Map(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""
      )
    );
  } catch (err) {
    // An absent file is the normal case for a language with no catalog; anything
    // else (bad JSON, unreadable file) is logged so it can be diagnosed.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[saropaWorkspace] ignored locale catalog ${file}:`, err);
    }
    return undefined;
  }
}

// Traditional Chinese tags. "zh.json" holds Simplified Chinese, so these must not
// fall back to it; English is the better result when they have no catalog.
const TRADITIONAL_CHINESE = /^zh-(tw|hk|mo|hant)(-|$)/;

// Select the catalog for a display language: the full tag first ("zh-cn"), then
// its base ("zh"), except for Traditional Chinese. Each call replaces the previous
// selection, so an unmatched language returns to English.
export function setLocale(language: string | undefined, localesDir: string): void {
  translated = new Map();
  // Catalog file names are lower case, and file systems may be case-sensitive.
  const full = language?.toLowerCase();
  if (!full) {
    return;
  }
  const base = TRADITIONAL_CHINESE.test(full) ? full : full.split("-")[0];
  // The set collapses the two candidates when there is no separate base to try.
  for (const candidate of new Set([full, base])) {
    const found = readCatalog(path.join(localesDir, `${candidate}.json`));
    if (found) {
      translated = found;
      return;
    }
  }
}

// Look up a key and interpolate {token} placeholders. Falls back to the key
// itself if missing, so a typo is visible rather than silently empty.
export function l10n(key: string, params?: Record<string, string | number>): string {
  // Per-key fallback: a partial translation shows English for what it lacks.
  const hit = translated.get(key) ?? english[key];
  // Dev-only missing-key warning (#34): a raw key falling through to the UI is a bug
  // (a typo, or a key added to code but never to en.json), but it must never spam a
  // production user's console — process.env.NODE_ENV is the standard Node/VS Code
  // extension-host signal for "not packaged for release" (esbuild's production build
  // sets it; the F5 dev host leaves it unset/"development"), so the warning fires
  // only while actually developing.
  if (hit === undefined && process.env.NODE_ENV !== "production") {
    console.warn(`[saropaWorkspace] missing l10n key: "${key}"`);
  }
  let value = hit ?? key;
  if (params) {
    for (const [token, replacement] of Object.entries(params)) {
      value = value.split(`{${token}}`).join(String(replacement));
    }
  }
  return value;
}
