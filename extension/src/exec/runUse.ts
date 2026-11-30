// "This run counts as a use": the one place the run paths report a successful run the
// user started, for the rating prompt. The exec layer has no ExtensionContext and must
// not import the activation layer (it would cycle), so the activation layer installs
// the listener once (the same injection pattern as setRoutineHooks) and each run path
// calls recordUse() at the point it learns its own outcome.
//
// The flag that decides whether a run counts travels separately from RunSource:
// RunSource feeds telemetry and tree rows, and an automatic run (chain follower, run on
// save, boot member) still reports "manual" there.

/** Internal, non-contributed twin of `saropaWorkspace.runPin` for runs the user did not start. */
export const RUN_PIN_AUTO_COMMAND = "saropaWorkspace.runPinAuto";

let useListener: (() => void) | undefined;

/** Installs (or clears, with undefined) the listener told about each counted use. */
export function setUseListener(listener: (() => void) | undefined): void {
  useListener = listener;
}

/**
 * Reports one successful use. A no-op before activation wires the listener. The
 * listener's own failure is swallowed so a rating-prompt problem can never break the
 * run that triggered it.
 */
export function recordUse(): void {
  try {
    useListener?.();
  } catch {
    // Deliberately ignored: the prompt is a side effect, never part of the run.
  }
}
