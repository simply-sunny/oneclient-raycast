import { Action, ActionPanel, Grid, Icon, LaunchProps } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useState } from "react";
import { getAccounts } from "./accounts";
import { CreateQuickLaunch, getInstances, launch, versionLabel } from "./instances";
import { errorDetails, getOneClient } from "./oneclient";

export default function LaunchInstance({ launchContext }: LaunchProps<{ launchContext?: { folder: string } }>) {
  // Empty until the dropdown reports a choice, which leaves the current account alone.
  const [account, setAccount] = useState("");
  const { data, error, isLoading } = usePromise(getInstances, [], {
    onError: () => {},
    onData: async (instances) => {
      const quick = instances.find((i) => i.folder_name === launchContext?.folder);
      if (quick) await launch(quick);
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
      {data?.map((instance) => (
        <Grid.Item
          key={instance.folder_name}
          content={instance.art ?? "extension-icon.png"}
          title={instance.name}
          subtitle={versionLabel(instance)}
          keywords={[instance.mc_version]}
          actions={
            <ActionPanel>
              <Action title="Launch Instance" icon={Icon.Play} onAction={() => launch(instance, account)} />
              <CreateQuickLaunch instance={instance} />
            </ActionPanel>
          }
        />
      ))}
    </Grid>
  );
}
