import { getPreferenceValues } from "@raycast/api";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const file = process.platform === "win32" ? "oneclient.exe" : "oneclient";
// Raycast on macOS does not get the shell's PATH, so also look where people put command line tools.
const folders = [
  ...(process.env.PATH ?? "").split(delimiter),
  join(homedir(), ".local", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];

export const CLI_DOWNLOAD = "https://github.com/Polyfrost/OneLauncher/releases/latest";
const PROBLEMS = {
  missing: "Install the OneClient CLI, or pick it in the extension's settings",
  mismatch: "The OneClient app and its CLI are different versions. Update the CLI, then restart OneClient",
  outdated: "This needs a newer OneClient CLI",
  timeout: "OneClient took too long to answer",
};

export class CliError extends Error {
  constructor(
    readonly problem: keyof typeof PROBLEMS,
    message = PROBLEMS[problem],
  ) {
    super(message);
  }
}

/** The CLI can't be used at all, so only what works without it is left. */
export const isUnusable = (error: unknown) =>
  error instanceof CliError && (error.problem === "missing" || error.problem === "mismatch");

export function cliPath() {
  const path = getPreferenceValues<Preferences>().cli || folders.map((f) => join(f, file)).find(existsSync);
  if (!path || !existsSync(path)) throw new CliError("missing");
  return path;
}

const BUSY = "another terminal is running a OneClient command";

/** OneClient refuses a command while another one runs, unless its window is open, so this waits for its turn. */
export async function runCli(...options: Parameters<typeof runOnce>) {
  const [, , , signal] = options;
  const giveUp = Date.now() + 15_000;
  for (;;) {
    try {
      return await runOnce(...options);
    } catch (error) {
      if (!(error as Error).message.startsWith(BUSY) || Date.now() > giveUp) throw error;
      await setTimeout(100, undefined, { signal });
    }
  }
}

async function runOnce(args: string[], timeout = 5 * 60_000, onOutput?: (text: string) => void, signal?: AbortSignal) {
  try {
    const running = run(cliPath(), args, {
      cwd: homedir(),
      timeout,
      signal,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    if (onOutput) {
      running.child.stdout?.on("data", onOutput);
      running.child.stderr?.on("data", (text: string) => text.includes(BUSY) || onOutput(text));
    }
    // Without this, a command that asks something would wait for an answer that can't come.
    running.child.stdin?.end();
    return (await running).stdout;
  } catch (error) {
    if (error instanceof CliError || signal?.aborted) throw error;
    const { stdout = "", stderr = "", killed } = error as { stdout?: string; stderr?: string; killed?: boolean };
    const message = (stdout + stderr).replace(/^(warning: .*\n?|error: )/gm, "").trim();
    if (killed) throw new CliError("timeout");
    if (message.includes("is a different version")) throw new CliError("mismatch");
    if (/^(unrecognized subcommand|unexpected argument)/.test(message)) throw new CliError("outdated");
    throw message ? new Error(message) : error;
  }
}

export const oneclient = (...args: string[]) => runCli(args);

/** Runs a command on one instance. By number, because OneClient also accepts names and those can repeat. */
export const cluster = ({ id }: { id: number }, ...args: string[]) => oneclient("cluster", String(id), ...args);
