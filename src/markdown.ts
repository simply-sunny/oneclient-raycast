/** Text from a file or OneClient, so nothing in it turns into links, images or formatting. */
export const safeMarkdown = (text: string) => text.replace(/[\\`*_{}[\]()<>#|!~]/g, "\\$&").replace(/\s*\n\s*/g, " ");
