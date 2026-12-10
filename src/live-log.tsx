import { Action, ActionPanel, Detail } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { open } from "node:fs/promises";
import { useEffect } from "react";

/** The end of the log, newest line first, because Raycast opens a page at the top and can't scroll it down. */
async function tail(path: string) {
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const length = Math.min(size, 16384);
    const { buffer } = await file.read(Buffer.alloc(length), 0, length, size - length);
    return buffer.toString().trimEnd().split("\n").slice(-100).reverse().join("\n");
  } finally {
    await file.close();
  }
}

export function LiveLog({ title, path }: { title: string; path: string }) {
  const { data, revalidate } = usePromise(tail, [path]);
  useEffect(() => {
    const timer = setInterval(revalidate, 1000);
    return () => clearInterval(timer);
  }, [revalidate]);

  return (
    <Detail
      navigationTitle={title}
      isLoading={data === undefined}
      markdown={data === undefined ? "" : `~~~~\n${data}\n~~~~`}
      actions={
        <ActionPanel>
          <Action.Open title="Open Latest Log" target={path} />
          <Action.CopyToClipboard title="Copy Log Path" content={path} />
        </ActionPanel>
      }
    />
  );
}
