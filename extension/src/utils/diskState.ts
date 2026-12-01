import * as vscode from "vscode";

// The one place a file's presence on disk is classified, shared by the actions that
// open or run a shortcut and by the bulk re-point offer.

// What is on disk at a URI. Only the file system's own "not found" means missing: a
// permission or connection error says nothing about the file, so nothing is re-pointed
// on the strength of it.
export type DiskState =
  | { readonly kind: "present"; readonly stat: vscode.FileStat }
  | { readonly kind: "missing" }
  | { readonly kind: "unknown"; readonly error: string };

/** The readable part of whatever was thrown. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * True when a file system error says the target is not there. A path that runs through
 * a file (a folder replaced by a file) cannot hold the target either.
 */
export function isMissingError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "FileNotFound" || code === "FileNotADirectory";
}

/** Stats a URI and says whether it is there, gone, or cannot be told. Never throws. */
export async function diskState(uri: vscode.Uri): Promise<DiskState> {
  try {
    return { kind: "present", stat: await vscode.workspace.fs.stat(uri) };
  } catch (err) {
    if (isMissingError(err)) {
      return { kind: "missing" };
    }
    return { kind: "unknown", error: errorText(err) };
  }
}
