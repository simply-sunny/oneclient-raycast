import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readDownload } from "../src/downloads";
import { download } from "../src/links";
import { fabric } from "./files";

const jar = fabric("built");
const answers: Record<string, Buffer> = {
  "https://example.com/My%20Mod.jar": jar,
  "https://moved.example.com/x.jar": jar,
};
globalThis.fetch = (async (url: string) => {
  const answer = answers[url];
  if (!answer)
    return new Response("<html>", {
      status: url.includes("expired") ? 200 : 404,
      headers: { "content-type": "text/html" },
    });
  const response = new Response(new Uint8Array(answer));
  Object.defineProperty(response, "url", { value: url.replace("https://moved.", "http://") });
  return response;
}) as typeof fetch;

test("a direct link is saved under its name", async () => {
  const path = await download({ url: "https://example.com/My%20Mod.jar", name: "My Mod.jar" });
  assert.deepEqual((await readDownload(path)).contents.ids, ["built"]);
  await assert.rejects(download({ url: "https://example.com/expired.jar", name: "x.jar" }), /not a file/);
  await assert.rejects(download({ url: "https://example.com/gone.jar", name: "x.jar" }), /404/);
  await assert.rejects(download({ url: "https://moved.example.com/x.jar", name: "x.jar" }), /not secure/);
  const all = join(tmpdir(), "oneclient-downloads");
  assert.ok(readdirSync(all).every((name) => readdirSync(join(all, name)).length));
  const old = join(all, "file-old");
  mkdirSync(old, { recursive: true });
  utimesSync(old, 0, 0);
  const next = await download({ url: "https://example.com/My%20Mod.jar", name: "My Mod.jar" });
  assert.deepEqual([existsSync(old), existsSync(path), existsSync(next)], [false, true, true]);
  assert.notEqual(dirname(path), dirname(next));
});
