import { Action, ActionPanel, closeMainWindow, Grid, Icon, LaunchProps, open } from "@raycast/api";
import { createDeeplink, executeSQL, showFailureToast, usePromise } from "@raycast/utils";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { promisify } from "node:util";
import { getAccounts, switchAccount } from "./accounts";
import { errorDetails, getOneClient, requireOneClient } from "./oneclient";
import { artPath, databasePath, gameDir, instanceDir } from "./paths";

interface Instance {
  name: string;
  folder_name: string;
  kind: number;
  mc_version: string;
  cover_path: string | null;
}

async function getInstances() {
  await requireOneClient();
  const instances = await executeSQL<Instance>(
    databasePath(),
    "SELECT name, folder_name, kind, mc_version, cover_path FROM clusters ORDER BY last_played DESC, name",
  );
  return instances.map((i) => ({ ...i, art: artPath(i.folder_name, i.mc_version, i.cover_path) }));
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
    <Grid
      columns={3}
      aspectRatio="16/9"
      fit={Grid.Fit.Fill}
      isLoading={isLoading}
      searchBarPlaceholder="Which instance?"
      searchBarAccessory={
        auth && (
          <Grid.Dropdown tooltip="Account" defaultValue={auth.current} onChange={setAccount}>
            {auth.accounts.map(({ id, username, note }) => (
              <Grid.Dropdown.Item key={id} value={id} title={note ? `${username} (${note})` : username} />
            ))}
          </Grid.Dropdown>
        )
      }
    >
      <Grid.EmptyView
        icon={error ? Icon.Warning : Icon.Box}
        {...(error ? errorDetails(error) : { title: "No Instances" })}
        actions={error && getOneClient}
      />
      {data?.map((instance) => {
        const log = join(gameDir(instance.folder_name, instance.kind), "logs", "latest.log");
        return (
          <Grid.Item
            key={instance.folder_name}
            content={instance.art ?? "extension-icon.png"}
            keywords={[instance.mc_version]}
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
    </Grid>
  );
}
