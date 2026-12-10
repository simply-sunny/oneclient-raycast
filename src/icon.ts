import { getPreferenceValues } from "@raycast/api";

/** The icon picked in settings. `extension-icon.png` has a dark twin, so it follows the system. */
export function instanceIcon() {
  const { icon } = getPreferenceValues<Preferences>();
  return icon === "system" ? "extension-icon.png" : `icon-${icon}.png`;
}
