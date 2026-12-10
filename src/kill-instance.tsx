import {
  Action,
  ActionPanel,
  Alert,
  confirmAlert,
  getPreferenceValues,
  Icon,
  List,
  popToRoot,
  showHUD,
} from "@raycast/api";
import { executeSQL, showFailureToast, usePromise } from "@raycast/utils";
import { execFile } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { OneClientError, requireOneClient } from "./oneclient";
import { databasePath } from "./paths";

interface Game {
  name: string;
  pid: number;
  pid_started_at: number;
}

const run = promisify(execFile);

/** When the process started, in Unix seconds. Throws if there is no such process. */
async function startTime(pid: number) {
  if (process.platform === "win32") {
    const script = `[DateTimeOffset]::new((Get-Process -Id ${pid} -ErrorAction Stop).StartTime).ToUnixTimeSeconds()`;
    return Number((await run("powershell", ["-NoProfile", "-Command", script])).stdout);
  }
  const { stdout } = await run("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { env: { LC_ALL: "C" } });
  return Date.parse(stdout.trim()) / 1000;
}

/** A process id gets reused after a game exits, so the start time has to match too. */
async function isRunning({ pid, pid_started_at }: Game) {
  try {
    return Math.abs((await startTime(pid)) - pid_started_at) <= 1;
  } catch {
    return false;
  }
}

async function getRunning() {
  await requireOneClient();
  const games = await executeSQL<Game>(
    databasePath(),
    `SELECT c.name, s.pid, s.pid_started_at FROM game_sessions s JOIN clusters c ON c.id = s.cluster_id
     WHERE s.ended_at IS NULL AND s.pid IS NOT NULL AND s.pid_started_at IS NOT NULL ORDER BY s.started_at DESC`,
  );
  const alive = await Promise.all(games.map(isRunning));
  return games.filter((_, i) => alive[i]);
}

async function exits(game: Game) {
  for (let i = 0; i < 20; i++) {
    if (!(await isRunning(game))) return true;
    await setTimeout(250);
  }
  return false;
}

/** False if the user backed out. */
async function kill(game: Game) {
  const { skipConfirm } = getPreferenceValues<Preferences>();
  if (!skipConfirm) {
    const confirmed = await confirmAlert({
      title: `Kill ${game.name}?`,
      message: "Unsaved progress may be lost.",
      primaryAction: { title: "Kill", style: Alert.ActionStyle.Destructive },
    });
    if (!confirmed) return false;
  }
  try {
    // Checked again because the list may have been open for a while.
    if (await isRunning(game)) {
      process.kill(game.pid, "SIGTERM");
      if (!(await exits(game))) {
        process.kill(game.pid, "SIGKILL");
        if (!(await exits(game))) throw new Error("It is still running");
      }
    }
    await showHUD(`Killed ${game.name}`);
  } catch (error) {
    await showFailureToast(error, { title: `Could not kill ${game.name}` });
  }
  return true;
}

export default function KillInstance() {
  const { data, error, isLoading } = usePromise(getRunning, [], {
    onError: () => {},
    // The picker is only for choosing between several.
    onData: async (games) => {
      if (games.length === 0) await showHUD("Nothing is running");
      // With nothing to pick from, backing out leaves the command.
      if (games.length === 1 && !(await kill(games[0]))) await popToRoot();
    },
  });

  return (
    <List isLoading={isLoading || (!error && (data?.length ?? 0) < 2)} searchBarPlaceholder="Which instance?">
      {error && <OneClientError error={error} />}
      {data &&
        data.length > 1 &&
        data.map((game) => (
          <List.Item
            key={game.pid}
            icon="extension-icon.png"
            title={game.name}
            actions={
              <ActionPanel>
                <Action title="Kill Instance" icon={Icon.XMarkCircle} onAction={() => kill(game)} />
              </ActionPanel>
            }
          />
        ))}
    </List>
  );
}
