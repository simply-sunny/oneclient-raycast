import assert from "node:assert/strict";
import { test } from "node:test";
import { readDownload } from "../src/downloads";
import { download, getRemoteFiles, parseLink } from "../src/links";
import { fabric } from "./files";

const jar = fabric("built");
const API = "https://api.github.com/repos/a/b";
const asset = (name: string) => ({
  name,
  browser_download_url: `https://github.com/a/b/releases/download/v1/${name}`,
  created_at: "2026-01-01T00:00:00Z",
  size: 10,
});
const answers: Record<string, unknown> = {
  [`${API}/releases/tags/v1`]: { name: "One", tag_name: "v1", assets: [asset("mod.jar"), asset("notes.txt")] },
  "https://example.com/My%20Mod.jar": jar,
};
globalThis.fetch = (async (url: string) => {
  const answer = answers[url];
  if (!answer)
    return new Response("<html>", {
      status: url.includes("expired") ? 200 : 404,
      headers: { "content-type": "text/html" },
    });
  return new Response(Buffer.isBuffer(answer) ? new Uint8Array(answer) : JSON.stringify(answer));
}) as typeof fetch;

const github = (url: string) => getRemoteFiles(parseLink(url) as Parameters<typeof getRemoteFiles>[0]);

test("a release lists what can be installed", async () => {
  const files = await github("https://github.com/a/b/releases/tag/v1");
  assert.deepEqual(
    files.map((f) => [f.name, f.release]),
    [["mod.jar", "One"]],
  );
  await assert.rejects(github("https://github.com/a/b/releases/tag/v2"), /nothing there/);
});

test("a direct link is saved under its name", async () => {
  const path = await download({ url: "https://example.com/My%20Mod.jar", name: "My Mod.jar" });
  assert.deepEqual((await readDownload(path)).contents.ids, ["built"]);
  await assert.rejects(download({ url: "https://example.com/expired.jar", name: "x.jar" }), /not a file/);
  await assert.rejects(download({ url: "https://example.com/gone.jar", name: "x.jar" }), /404/);
});
