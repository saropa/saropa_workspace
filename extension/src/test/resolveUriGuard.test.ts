// Static guard: an action that opens or uses a shortcut's file must get it through
// existingFileUri (commands/missingShortcut.ts), which checks the file exists. Every
// direct resolveUri call is listed here with its count, so a new one fails this test.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

// Direct callers that do not open a file that may be gone: display, path comparison,
// unattended skip logic, and the shared helper itself.
const ALLOWED: Record<string, number> = {
  "activation/activationHelpers.ts": 2,
  "commands/boardOvernight.ts": 1,
  "commands/bootSequence.ts": 1,
  "commands/configureRunEnv.ts": 1,
  "commands/fileOps.ts": 1,
  "commands/focusMode.ts": 1,
  "commands/missingShortcut.ts": 1,
  "commands/shortcutArgResolution.ts": 2,
  "commands/shortcutTailFollow.ts": 1,
  "commands/siblingRepoint.ts": 1,
  "exec/scheduler.ts": 1,
  "import/favoritesKdcroBookmarks.ts": 1,
  "model/shortcutStoreBase.ts": 1,
  "model/shortcutStoreRefresh.ts": 1,
  "views/configureRunPanel.ts": 2,
  "views/configureRunShell.ts": 1,
  "views/customizePanel.ts": 1,
  "views/launcherViewMessages.ts": 1,
  "views/plannerPanelData.ts": 1,
  "views/recipesTreeProvider.ts": 1,
  "views/shortcutDecorations.ts": 1,
  "views/shortcutTreeNodes.ts": 3,
};

// Direct-call counts per source file (tests excluded), keyed by forward-slash path.
function resolveUriCalls(dir: string, root: string, out: Record<string, number>): Record<string, number> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "test") {
        resolveUriCalls(full, root, out);
      }
    } else if (entry.name.endsWith(".ts")) {
      const count = fs.readFileSync(full, "utf8").match(/\.resolveUri\(/g)?.length ?? 0;
      if (count > 0) {
        out[path.relative(root, full).replace(/\\/g, "/")] = count;
      }
    }
  }
  return out;
}

test("only the listed places resolve a shortcut's file without checking it exists", () => {
  const src = path.resolve(__dirname, "..", "..", "src");
  assert.deepEqual(
    resolveUriCalls(src, src, {}),
    ALLOWED,
    "An action that opens a shortcut's file must call existingFileUri. If this call does not, update the list."
  );
});
