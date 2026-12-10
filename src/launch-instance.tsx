import { Action, ActionPanel, closeMainWindow, Icon, List, open } from "@raycast/api";
import { executeSQL, showFailureToast, usePromise } from "@raycast/utils";
import { execFile } from "node:child_process";
import { useState } from "react";
import { promisify } from "node:util";
import { getAccounts, switchAccount } from "./accounts";
import { instanceIcon } from "./icon";
import { OneClientError, requireOneClient } from "./oneclient";
import { databasePath } from "./paths";

interface Instance {
  name: string;
  folder_name: string;
  mc_version: string;
}

async function getInstances() {
  await requireOneClient();
  return executeSQL<Instance>(
    databasePath(),
    "SELECT name, folder_name, mc_version FROM clusters ORDER BY last_played DESC, name",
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

export default function LaunchInstance() {
  // Empty until the dropdown reports a choice, which leaves the current account alone.
  const [account, setAccount] = useState("");
  const { data, error, isLoading } = usePromise(getInstances, [], { onError: () => {} });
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
      {data?.map((instance) => (
        <List.Item
          key={instance.folder_name}
          icon={instanceIcon()}
          title={instance.name}
          actions={
            <ActionPanel>
              <Action title="Launch Instance" icon={Icon.Play} onAction={() => launch(instance, account)} />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
