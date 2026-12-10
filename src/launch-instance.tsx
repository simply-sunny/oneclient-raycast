import { Action, ActionPanel, closeMainWindow, Icon, LaunchProps, List, open } from "@raycast/api";
import { createDeeplink, executeSQL, showFailureToast, usePromise } from "@raycast/utils";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { promisify } from "node:util";
import { getAccounts, switchAccount } from "./accounts";
import { OneClientError, requireOneClient } from "./oneclient";
import { databasePath, gameDir, instanceDir } from "./paths";

interface Instance {
  name: string;
  folder_name: string;
  kind: number;
  mc_version: string;
}

async function getInstances() {
  await requireOneClient();
  return executeSQL<Instance>(
    databasePath(),
    "SELECT name, folder_name, kind, mc_version FROM clusters ORDER BY last_played DESC, name",
  );
}

async function launch({ name, folder_name }: Instance, account: string) {
  try {
    if (account) switchAccount(account);
    if (process.platform === "darwin") {
      // macOS has no oneclient:// links. A second copy of the app passes the request to the one already open.
      const args = ["-n", "-b", "org.polyfrost.OneClient", "--args", "--launch", folder_name];
      await promisify(execFile)("/usr/bin/open", args);
    } else {
      await open(`oneclient://launch/${encodeURIComponent(folder_name)}`);
    }
    await closeMainWindow();
  } catch (error) {
    await showFailureToast(error, { title: `Could not launch ${name}` });
  }
}

export default function LaunchInstance({ launchContext }: LaunchProps<{ launchContext?: { folder: string } }>) {
  // Empty until the dropdown reports a choice, which leaves the current account alone.
  const [account, setAccount] = useState("");
  const { data, error, isLoading } = usePromise(getInstances, [], {
    onError: () => {},
    onData: async (instances) => {
      const quick = instances.find((i) => i.folder_name === launchContext?.folder);
      if (quick) await launch(quick, "");
    },
  });
  const { data: auth } = usePromise(async () => getAccounts(), [], { onError: () => {} });

  return (
    <List
      isLoading={isLoading}
      searchBarPlaceholder="Which instance?"
      searchBarAccessory={
        auth && (
          <List.Dropdown tooltip="Account" defaultValue={auth.current} onChange={setAccount}>
            {auth.accounts.map(({ id, username, note }) => (
              <List.Dropdown.Item key={id} value={id} title={note ? `${username} (${note})` : username} />
            ))}
          </List.Dropdown>
        )
      }
    >
      {error ? <OneClientError error={error} /> : <List.EmptyView icon={Icon.Box} title="No Instances" />}
      {data?.map((instance) => {
        const log = join(gameDir(instance.folder_name, instance.kind), "logs", "latest.log");
        return (
          <List.Item
            key={instance.folder_name}
            icon="extension-icon.png"
            title={instance.name}
            actions={
              <ActionPanel>
                <Action title="Launch Instance" icon={Icon.Play} onAction={() => launch(instance, account)} />
                <Action.CreateQuicklink
                  title="Create Quick Launch"
                  quicklink={{
                    name: `Launch ${instance.name}`,
                    link: createDeeplink({ command: "launch-instance", context: { folder: instance.folder_name } }),
                  }}
                />
                <Action.Open title="Open Folder" icon={Icon.Folder} target={instanceDir(instance.folder_name)} />
                {existsSync(log) && <Action.Open title="Open Latest Log" icon={Icon.Document} target={log} />}
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}
