import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import {
  LibraryScript,
  ScriptRequirement,
  resolveScriptEntry,
} from "../model/scriptLibrary";
import {
  Shortcut,
  KNOWN_CONFIG_DIRS,
  configDirName,
  configuredProjectFileRelative,
} from "../model/shortcut";
import { runShortcut } from "./runner";
import { findOnPath } from "./interpreterDetect";
import {
  hasInteractiveTokens,
  resolveRememberedTokens,
  cloneWithResolvedTokens,
} from "./promptTokens";
import { l10n } from "../i18n/l10n";

// Environment variable that hands a library script the project config file to read its
// `rate_prompt` opt-out from. The Python side (`_shared/saropa_rate_notice.py`) reads
// the same name; a script cannot read the configDir setting or rely on its own cwd.
export const PROJECT_FILE_ENV = "SAROPA_WORKSPACE_PROJECT_FILE";

// The project config file a library script should read, for one project folder: the
// configured location when it exists, else the first known legacy location that does
// (the same order the store reads in), else the configured path, which the script
// treats as "no file".
export function projectFileForScript(projectRoot: string): string {
  const configured = path.join(projectRoot, configuredProjectFileRelative());
  if (fs.existsSync(configured)) {
    return configured;
  }
  const currentDir = configDirName();
  for (const dir of KNOWN_CONFIG_DIRS) {
    if (dir === currentDir) {
      continue;
    }
    const legacy = path.join(projectRoot, dir, "saropa-workspace.json");
    if (fs.existsSync(legacy)) {
      return legacy;
    }
  }
  return configured;
}

// The manifest-declared `requires` entries not found on PATH, excluding ones marked
// `optional` (a script that degrades gracefully without a tool, like device-connect's
// scrcpy mirror, should not block the run over it — only the tools it cannot proceed
// without do). Checked at run time rather than cached, since installing a tool between
// runs should immediately unblock the next one.
export function missingRequirements(script: LibraryScript): ScriptRequirement[] {
  return script.requires.filter(
    (req) => req.type === "command" && !req.optional && !findOnPath(req.name)
  );
}

// Synthesize a Shortcut from a manifest entry so the run pipeline (and, separately,
// the Set Params editor) handles interpreter resolution, token expansion
// ($workspaceRoot), interactive tokens (${prompt:...}), and terminal/background
// routing exactly as it would for a user-authored shortcut. The id uses the
// `library:` prefix so it never collides with a user shortcut's UUID, and so
// promptMemory keys a script's remembered params separately from any pin's.
// Exported so runLibraryScript and the "Set Params" command build the identical
// shortcut shape — the promptMemory key must match exactly, or a value set from
// one would not be read by the other.
export function buildScriptShortcut(
  script: LibraryScript,
  extensionPath: string
): Shortcut {
  const entryPath = resolveScriptEntry(extensionPath, script.entry);
  return {
    id: `library:${script.id}`,
    path: entryPath,
    label: script.label,
    scope: "project",
    order: 0,
    exec: {
      command: script.config.command,
      args: script.config.args,
      cwd: script.config.cwd,
      runLocation: script.config.runLocation,
    },
  };
}

// Run a bundled library script by synthesizing a Shortcut from its manifest
// entry and routing it through the existing run pipeline. The script's config
// (command, args, cwd, runLocation) maps 1:1 to ShortcutExecConfig, so the
// runner resolves the interpreter, expands $workspaceRoot, and opens a terminal
// exactly as it would for a user-authored shortcut.
export async function runLibraryScript(
  script: LibraryScript,
  extensionPath: string
): Promise<void> {
  const shortcut = buildScriptShortcut(script, extensionPath);
  const entryPath = shortcut.path;

  if (!fs.existsSync(entryPath)) {
    void vscode.window.showErrorMessage(
      l10n("scripts.run.missingEntry", { name: script.label })
    );
    return;
  }

  // The project the script works on. Read once and null-checked in the same place it
  // is used, so the run below never indexes an empty folder list.
  const projectFolder = vscode.workspace.workspaceFolders?.[0];
  if (!projectFolder) {
    void vscode.window.showWarningMessage(
      l10n("scripts.run.noWorkspace", { name: script.label })
    );
    return;
  }

  // Pre-flight the manifest's declared tool requirements before opening a terminal, so
  // a missing dependency (adb, scrcpy, ...) surfaces as a named diagnostic toast instead
  // of a cryptic mid-script failure the user has to scroll the terminal to find.
  const missing = missingRequirements(script);
  if (missing.length > 0) {
    const list = missing.map((req) => `${req.name} (${req.reason})`).join("; ");
    void vscode.window.showErrorMessage(
      l10n("scripts.run.missingRequirement", { name: script.label, list })
    );
    return;
  }

  // A bundled script is meant to be set up once and rerun the same way every
  // time (e.g. organize-output's target folder), not re-asked on every run —
  // unlike a user shortcut, which defaults to a fresh prompt (see runShortcut)
  // with an explicit "Run with Last Parameters" opt-in. So resolve interactive
  // tokens from memory here, before handing off: the first run still prompts
  // (and remembers), every run after that is silent. Only a token never
  // answered before still prompts, mirroring runWithLastParams for pins.
  let effectiveShortcut = shortcut;
  if (hasInteractiveTokens(shortcut)) {
    const values = await resolveRememberedTokens(shortcut);
    if (values === undefined) {
      void vscode.window.showInformationMessage(
        l10n("run.canceledPromptToast", { name: script.label })
      );
      return;
    }
    effectiveShortcut = cloneWithResolvedTokens(shortcut, values);
  }

  // The script's entry file lives in the extension install, which belongs to no
  // workspace folder, so the planner would resolve $workspaceRoot (and with it the
  // manifest's cwd) to the script's own folder. Pass the open project folder as the
  // token instead; the first folder is the same rule recipe shell actions use.
  const projectRoot = projectFolder.uri.fsPath;
  const runShortcutWithEnv: Shortcut = {
    ...effectiveShortcut,
    exec: {
      ...effectiveShortcut.exec,
      env: {
        ...(effectiveShortcut.exec?.env ?? {}),
        [PROJECT_FILE_ENV]: projectFileForScript(projectRoot),
      },
    },
  };

  const uri = vscode.Uri.file(entryPath);
  try {
    // Running a library script is a user gesture that bypasses runShortcutCommand,
    // so the use flag is set here.
    await runShortcut(runShortcutWithEnv, uri, "manual", {
      extraTokens: { workspaceRoot: projectRoot },
      countUse: true,
    });
  } catch (err: unknown) {
    // runShortcut surfaces most failures internally, but a truly unexpected
    // throw (malformed plan, missing interpreter) should not vanish silently.
    const detail = err instanceof Error ? err.message : String(err);
    void vscode.window.showErrorMessage(
      l10n("scripts.run.failed", { name: script.label, detail })
    );
  }
}
