import assert from "node:assert/strict";
import { test } from "node:test";
import { readDownload } from "../src/downloads";
import { download } from "../src/links";
import { fabric } from "./files";

const jar = fabric("built");
const answers: Record<string, Buffer> = {
  "https://example.com/My%20Mod.jar": jar,
};
globalThis.fetch = (async (url: string) => {
  const answer = answers[url];
  if (!answer)
    return new Response("<html>", {
      status: url.includes("expired") ? 200 : 404,
      headers: { "content-type": "text/html" },
    });
  return new Response(new Uint8Array(answer));
}) as typeof fetch;

test("a direct link is saved under its name", async () => {
  const path = await download({ url: "https://example.com/My%20Mod.jar", name: "My Mod.jar" });
  assert.deepEqual((await readDownload(path)).contents.ids, ["built"]);
  await assert.rejects(download({ url: "https://example.com/expired.jar", name: "x.jar" }), /not a file/);
  await assert.rejects(download({ url: "https://example.com/gone.jar", name: "x.jar" }), /404/);
});
