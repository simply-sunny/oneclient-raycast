import { Action, ActionPanel, Color, Grid, Icon, Keyboard } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getRunning, stop } from "./games";
import { CreateQuickLaunch, getInstances, launch, versionLabel } from "./instances";
import { errorDetails, getOneClient } from "./oneclient";
import { gameDir, instanceDir } from "./paths";

async function getStatus() {
  const [instances, running] = await Promise.all([getInstances(), getRunning()]);
  return instances.map((instance) => ({
    ...instance,
    games: running.filter((g) => g.folder_name === instance.folder_name),
  }));
}

export default function BrowseInstances() {
  const { data, error, isLoading, revalidate } = usePromise(getStatus, [], { onError: () => {} });

  return (
    <Grid
      columns={3}
      aspectRatio="16/9"
      fit={Grid.Fit.Fill}
      isLoading={isLoading}
      searchBarPlaceholder="Search instances"
    >
      <Grid.EmptyView
        icon={error ? Icon.Warning : Icon.Box}
        {...(error ? errorDetails(error) : { title: "No Instances" })}
        actions={error && getOneClient}
      />
      {data?.map((instance) => {
        const folder = gameDir(instance.folder_name, instance.kind);
        const log = join(folder, "logs", "latest.log");
        const screenshots = join(folder, "screenshots");
        const [game] = instance.games;
        return (
          <Grid.Item
            key={instance.folder_name}
            content={instance.art ?? "extension-icon.png"}
            title={instance.name}
            subtitle={[versionLabel(instance), game && "Running"].filter(Boolean).join(" · ")}
            keywords={[instance.mc_version]}
            accessory={game && { icon: { source: Icon.CircleFilled, tintColor: Color.Green }, tooltip: "Running" }}
            actions={
              <ActionPanel>
                <ActionPanel.Section title="Files">
                  <Action.Open title="Open Game Folder" icon={Icon.Folder} target={folder} />
                  {existsSync(log) && <Action.Open title="Open Latest Log" icon={Icon.Document} target={log} />}
                  {existsSync(screenshots) && (
                    <Action.Open title="Open Screenshots Folder" icon={Icon.Image} target={screenshots} />
                  )}
                  {folder !== instanceDir(instance.folder_name) && (
                    <Action.Open
                      title="Open Instance Folder"
                      icon={Icon.Box}
                      target={instanceDir(instance.folder_name)}
                    />
                  )}
                  <Action.CopyToClipboard title="Copy Game Folder Path" content={folder} />
                </ActionPanel.Section>
                <ActionPanel.Section title="Play">
                  {game ? (
                    <Action
                      title="Stop Instance"
                      icon={Icon.Stop}
                      onAction={async () => {
                        await stop(game);
                        revalidate();
                      }}
                    />
                  ) : (
                    <Action title="Launch Instance" icon={Icon.Play} onAction={() => launch(instance)} />
                  )}
                  <CreateQuickLaunch instance={instance} />
                </ActionPanel.Section>
                <Action
                  title="Refresh"
                  icon={Icon.ArrowClockwise}
                  shortcut={Keyboard.Shortcut.Common.Refresh}
                  onAction={revalidate}
                />
              </ActionPanel>
            }
          />
        );
      })}
    </Grid>
  );
}
