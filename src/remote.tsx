import { Action, ActionPanel, Icon, List, useNavigation } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { InstallForm } from "./install-form";
import { Instance } from "./instances";
import { download, getRemoteFiles, Link, RemoteFile } from "./links";
import { Content } from "./packages";
import { withToast } from "./toast";

export interface Scope {
  instance?: Instance;
  replaces?: Content;
  onDone?: () => void;
}

/** Downloads, then asks where the files go. */
export function useDownload(scope: Scope) {
  const { push } = useNavigation();
  return async (name: string, get: () => Promise<string[]>) => {
    let paths: string[] = [];
    const done = await withToast(
      `Downloading ${name}`,
      `Downloaded ${name}`,
      `Could not download ${name}`,
      async () => {
        paths = await get();
      },
    );
    if (done) push(<InstallForm paths={paths} {...scope} />);
  };
}

const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function RemoteFiles({ link, ...scope }: { link: Extract<Link, { type: "github" }> } & Scope) {
  const { data, error, isLoading, revalidate } = usePromise(getRemoteFiles, [link], { onError: () => {} });
  const start = useDownload(scope);
  const browser = <Action.OpenInBrowser url={link.url} />;

  const item = (file: RemoteFile) => (
    <List.Item
      key={file.url}
      icon={Icon.Box}
      title={file.name}
      subtitle={file.release}
      accessories={[{ text: size(file.size) }, { date: file.date, tooltip: file.date.toLocaleString() }]}
      actions={
        <ActionPanel>
          <Action
            title="Download and Install…"
            icon={Icon.Download}
            onAction={() => start(file.name, async () => [await download(file)])}
          />
          {browser}
        </ActionPanel>
      }
    />
  );

  return (
    <List isLoading={isLoading} navigationTitle={link.name} searchBarPlaceholder="Search releases">
      <List.EmptyView
        icon={error ? Icon.Warning : Icon.Box}
        title={error ? "Could Not Read GitHub" : "Nothing to Install"}
        description={error?.message ?? "Its releases have no mods, packs or shaders."}
        actions={
          <ActionPanel>
            <Action title="Retry" icon={Icon.ArrowClockwise} onAction={revalidate} />
            {browser}
          </ActionPanel>
        }
      />
      {data?.map(item)}
    </List>
  );
}
