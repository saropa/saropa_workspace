import { Shortcut, ShortcutExecConfig } from "../model/shortcut";

// What a caller changed on the copy of a shortcut it handed to one action, so a retry
// can lay exactly that over the stored shortcut. No `vscode` import.

// The settings a one-off run replaces: typed overrides and remembered prompt values.
// Everything else comes from the stored shortcut.
const ONE_OFF_KEYS = ["command", "args", "cwd", "env"] as const;

/**
 * The one-off values: those that differ from what was stored when the copy was handed
 * over. A cleared value is a difference too, and is kept as `undefined`.
 */
export function oneOffExec(
  handed: ShortcutExecConfig | undefined,
  stored: ShortcutExecConfig | undefined
): Partial<ShortcutExecConfig> {
  const changed = ONE_OFF_KEYS.filter(
    (key) => JSON.stringify(handed?.[key]) !== JSON.stringify(stored?.[key])
  );
  return Object.fromEntries(changed.map((key) => [key, handed?.[key]]));
}

/** The stored shortcut with the one-off values laid over it; unchanged when there are none. */
export function withOneOffExec(current: Shortcut, oneOff: Partial<ShortcutExecConfig>): Shortcut {
  return Object.keys(oneOff).length === 0
    ? current
    : { ...current, exec: { ...current.exec, ...oneOff } };
}
