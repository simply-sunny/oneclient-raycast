import { getPreferenceValues } from "@raycast/api";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const file = process.platform === "win32" ? "oneclient.exe" : "oneclient";
// Raycast does not read the shell's PATH, so look where people put command line tools.
const folders = [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];

export async function oneclient(...args: string[]) {
  const path = getPreferenceValues<Preferences>().cli || folders.map((f) => join(f, file)).find(existsSync);
  if (!path) throw new Error("Install the OneClient CLI, or pick it in the extension's preferences");
  try {
    return (await run(path, args)).stdout;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw stderr ? new Error(stderr.replace(/^error:\s*/, "")) : error;
  }
}
