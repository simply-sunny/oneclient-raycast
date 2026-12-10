import { Action, ActionPanel, Grid, Icon, Keyboard } from "@raycast/api";
import { executeSQL, usePromise } from "@raycast/utils";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { useState } from "react";
import { errorDetails, getOneClient, requireOneClient } from "./oneclient";
import { databasePath, gameDir } from "./paths";

interface Instance {
  name: string;
  folder_name: string;
  kind: number;
  mc_version: string;
}

interface Screenshot {
  path: string;
  instance: string;
  versions: string[];
  taken: Date;
}

async function getScreenshots() {
  await requireOneClient();
  const instances = await executeSQL<Instance>(
    databasePath(),
    "SELECT name, folder_name, kind, mc_version FROM clusters ORDER BY last_played DESC, name",
  );

  // Instances can share a game folder, so each folder is read once.
  const folders = new Map<string, Instance[]>();
  for (const instance of instances) {
    const folder = join(gameDir(instance.folder_name, instance.kind), "screenshots");
    folders.set(folder, [...(folders.get(folder) ?? []), instance]);
  }

  const screenshots: Screenshot[] = [];
  for (const [folder, sharing] of folders) {
    const files = await readdir(folder).catch(() => []);
    for (const file of files.filter((f) => /\.(png|jpe?g)$/i.test(f))) {
      const path = join(folder, file);
      const { birthtime } = await stat(path);
      screenshots.push({
        path,
        instance: sharing.map((i) => i.name).join(", "),
        versions: sharing.map((i) => i.mc_version),
        taken: birthtime,
      });
    }
  }
  screenshots.sort((a, b) => b.taken.getTime() - a.taken.getTime());
  // Last played first, like the instance list.
  return { screenshots, versions: [...new Set(instances.map((i) => i.mc_version))] };
}

export default function Screenshots() {
  const [version, setVersion] = useState("all");
  const { data, error, isLoading } = usePromise(getScreenshots, [], { onError: () => {} });
  const shown = data?.screenshots.filter((s) => version === "all" || s.versions.includes(version));

  return (
    <Grid
      isLoading={isLoading}
      columns={3}
      aspectRatio="16/9"
      searchBarPlaceholder="Search screenshots"
      searchBarAccessory={
        data && (
          <Grid.Dropdown tooltip="Version" storeValue onChange={setVersion}>
            <Grid.Dropdown.Item value="all" title="All Versions" />
            {data.versions.map((v) => (
              <Grid.Dropdown.Item key={v} value={v} title={v} />
            ))}
          </Grid.Dropdown>
        )
      }
    >
      <Grid.EmptyView
        icon={error ? Icon.Warning : Icon.Image}
        {...(error ? errorDetails(error) : { title: "No Screenshots", description: "Press F2 in game to take one." })}
        actions={error && getOneClient}
      />
      {shown?.map(({ path, instance, taken }) => (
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
