/** Text from a file or OneClient, so nothing in it turns into links, images or formatting. */
// As character codes, because Raycast reads \( and \[ as the start of a formula.
export const safeMarkdown = (text: string) =>
  text.replace(/[\\`*_{}[\]()<>#|!~$&]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\s*\n\s*/g, " ");
