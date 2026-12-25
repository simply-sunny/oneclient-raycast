import { Keyboard } from "@raycast/api";

/** Cmd on macOS and Ctrl on Windows, with Shift when asked for. */
export function shortcut(key: Keyboard.KeyEquivalent, shift?: "shift"): Keyboard.Shortcut {
  const more = shift ? [shift] : [];
  return { macOS: { modifiers: ["cmd", ...more], key }, Windows: { modifiers: ["ctrl", ...more], key } };
}
