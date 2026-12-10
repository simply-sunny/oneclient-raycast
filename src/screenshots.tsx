import { Action, ActionPanel, Grid, Icon, Keyboard } from "@raycast/api";
import { executeSQL, usePromise } from "@raycast/utils";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { errorDetails, getOneClient, requireOneClient } from "./oneclient";
import { databasePath, gameDir } from "./paths";

interface Instance {
  name: string;
  folder_name: string;
  kind: number;
}

interface Screenshot {
  path: string;
  instance: string;
  taken: Date;
}

async function getScreenshots() {
  await requireOneClient();
  const instances = await executeSQL<Instance>(databasePath(), "SELECT name, folder_name, kind FROM clusters");

  // Instances can share a game folder, so each folder is read once.
  const folders = new Map<string, string[]>();
  for (const { name, folder_name, kind } of instances) {
    const folder = join(gameDir(folder_name, kind), "screenshots");
    folders.set(folder, [...(folders.get(folder) ?? []), name]);
  }

  const screenshots: Screenshot[] = [];
  for (const [folder, names] of folders) {
    const files = await readdir(folder).catch(() => []);
    for (const file of files.filter((f) => /\.(png|jpe?g)$/i.test(f))) {
      const path = join(folder, file);
      const { birthtime } = await stat(path);
      screenshots.push({ path, instance: names.join(", "), taken: birthtime });
    }
  }
  return screenshots.sort((a, b) => b.taken.getTime() - a.taken.getTime());
}

export default function Screenshots() {
  const { data, error, isLoading } = usePromise(getScreenshots, [], { onError: () => {} });

  return (
    <Grid isLoading={isLoading} columns={3} aspectRatio="16/9" searchBarPlaceholder="Search screenshots">
      <Grid.EmptyView
        icon={error ? Icon.Warning : Icon.Image}
        {...(error ? errorDetails(error) : { title: "No Screenshots", description: "Press F2 in game to take one." })}
        actions={error && getOneClient}
      />
      {data?.map(({ path, instance, taken }) => (
        <Grid.Item
          key={path}
          content={{ source: path }}
          title={taken.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
          subtitle={instance}
          keywords={[instance]}
          quickLook={{ path }}
          actions={
            <ActionPanel>
              <Action.Open title="Open Screenshot" target={path} />
              <Action.CopyToClipboard title="Copy Screenshot" content={{ file: path }} />
              <Action.ToggleQuickLook shortcut={Keyboard.Shortcut.Common.ToggleQuickLook} />
              <Action.ShowInFinder path={path} />
            </ActionPanel>
          }
        />
      ))}
    </Grid>
  );
}
