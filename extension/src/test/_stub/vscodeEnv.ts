// vscode.env stand-in for the test stub: a recording clipboard and openExternal, so a test
// can assert what was copied or opened. Split out of vscode.ts to keep that file small.

import type { Uri } from "./vscodeTypes";
import { __clipboardWrites, clearClipboardWrites, recordClipboardWrite } from "./vscodeExtras";

const externalOpens: string[] = [];
// What openExternal reports: true (opened) unless a test models the host refusing.
let externalOpenResult = true;

/** Stub of `vscode.env`: only the clipboard and openExternal the extension uses. */
export const env = {
  clipboard: {
    async writeText(value: string): Promise<void> {
      recordClipboardWrite(value);
    },
    async readText(): Promise<string> {
      const writes = __clipboardWrites();
      return writes[writes.length - 1] ?? "";
    },
  },
  async openExternal(target: Uri): Promise<boolean> {
    externalOpens.push(target.toString());
    return externalOpenResult;
  },
};

/** Test hook: the URLs openExternal was called with since the last reset, in order. */
export function __externalOpens(): readonly string[] {
  return externalOpens;
}

/** Test hook: sets what openExternal reports, to model a URL the host did not open. */
export function __setExternalOpenResult(opened: boolean): void {
  externalOpenResult = opened;
}

/** Test hook: empties the clipboard and the opened-URL log, and restores a successful open. */
export function __resetEnv(): void {
  clearClipboardWrites();
  externalOpens.length = 0;
  externalOpenResult = true;
}
