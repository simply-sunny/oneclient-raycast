import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { fit, madeFor } from "../src/compat";
import { getDownloads, readDownload, sameRelease } from "../src/downloads";
import { readContents } from "../src/jar";
import { withZip } from "../src/zip";
import { readPack } from "../src/packs";
import { fabric, folder, save, zip } from "./files";
import { raycast } from "./raycast-api";

const on = (mc_version: string, mc_loader: number) => ({ mc_version, mc_loader });
const FORGE = 1;
const NEOFORGE = 2;
const QUILT = 3;
const FABRIC = 4;
const toml = (range: string) =>
  `[[mods]]\nmodId="demo"\ndisplayName="Demo"\nversion="2.0"\n[[dependencies.demo]]\nmodId="minecraft"\nversionRange="${range}"`;

test("mods for each loader", async () => {
  const cases: [string, Record<string, string>, number, number][] = [
    [
      "fabric",
      { "fabric.mod.json": '{"id":"demo","name":"Demo","version":"2.0","depends":{"minecraft":"~1.21.5"}}' },
      FABRIC,
      FORGE,
    ],
    [
      "quilt",
      {
        "quilt.mod.json":
          '{"quilt_loader":{"id":"demo","version":"2.0","metadata":{"name":"Demo"},"depends":[{"id":"minecraft","versions":"~1.21.5"}]}}',
      },
      QUILT,
      FABRIC,
    ],
    ["forge", { "META-INF/mods.toml": toml("[1.21.5,1.22)") }, FORGE, NEOFORGE],
    ["neoforge", { "META-INF/neoforge.mods.toml": toml("[1.21.5]") }, NEOFORGE, FORGE],
    [
      "old forge",
      { "mcmod.info": '[{"modid":"demo","name":"Demo","version":"2.0","mcversion":"1.21.5"}]' },
      FORGE,
      FABRIC,
    ],
  ];
  for (const [name, files, right, wrong] of cases) {
    const contents = await readContents(save(`${name}.jar`, zip(files)));
    assert.deepEqual(
      [contents.kinds, contents.ids, contents.name, contents.version],
      [["mod"], ["demo"], "Demo", "2.0"],
      name,
    );
    assert.equal(fit(contents, on("1.21.5", right)), "yes", name);
    assert.equal(fit(contents, on("1.21.5", wrong)), "no", name);
    assert.equal(fit(contents, on("1.20.1", right)), "no", name);
    assert.ok(madeFor(contents), name);
  }
});

test("other content is told apart by what is inside, not by its name", async () => {
  const kinds = async (files: Record<string, string>) => (await readContents(save("mod-1.21.5.zip", zip(files)))).kinds;
  assert.deepEqual(await kinds({ "shaders/final.fsh": "" }), ["shader"]);
  assert.deepEqual(await kinds({ "pack.mcmeta": "{}", "assets/a.png": "" }), ["resourcepack"]);
  assert.deepEqual(await kinds({ "pack.mcmeta": "{}", "data/a.json": "" }), ["datapack"]);
  assert.deepEqual(await kinds({ "pack.mcmeta": "{}", "assets/a": "", "data/a": "" }), ["resourcepack", "datapack"]);
  assert.deepEqual(await kinds({ "modrinth.index.json": '{"name":"P","dependencies":{"minecraft":"1.21.5"}}' }), [
    "modpack",
  ]);
  assert.deepEqual(await kinds({ "level.dat": "" }), []);
  assert.deepEqual(await kinds({ "holiday.jpg": "" }), []);
});

test("a file that does not say what it needs is unknown, not compatible", async () => {
  const contents = await readContents(save("bare.jar", zip({ "fabric.mod.json": '{"id":"bare","version":"1"}' })));
  assert.equal(fit(contents, on("1.21.5", FABRIC)), "unknown");
  const unreadable = await readContents(save("odd.jar", zip({ "fabric.mod.json": "{" })));
  assert.ok(unreadable.problem);
});

test("broken and unfinished files", async () => {
  await assert.rejects(readContents(save("text.jar", "nope")), /damaged/);
  const whole = fabric("cut");
  await assert.rejects(readContents(save("cut.jar", whole.subarray(0, whole.length - 30))), /damaged/);
  const flipped = Buffer.from(whole);
  flipped[flipped.indexOf("cut")]++;
  await assert.rejects(
    withZip(save("flipped.jar", flipped), (z) => z.verify()),
    /damaged/,
  );
});

test("a file whose list of contents is damaged is refused", async () => {
  const good = fabric("alpha", "1.0.0");
  const last = good.lastIndexOf("PK\x01\x02", undefined, "latin1");
  for (const at of [28, 30, 32]) {
    const bad = Buffer.from(good);
    bad.writeUInt16LE(bad.readUInt16LE(last + at) + 5, last + at);
    await assert.rejects(readDownload(save(`list ${at}.jar`, bad)), /damaged/);
  }
});

test("a small file can't freeze the reader or fill the memory", async () => {
  const blank = ["\n", "\r", "\r\n", "\u2028", " \n"].map((line) => line.repeat(200_000));
  const start = performance.now();
  for (const lines of blank) {
    const files = { "META-INF/mods.toml": `${lines}${toml("[1.21.5]")}${lines}` };
    assert.deepEqual((await readContents(save("blank.jar", zip(files)))).ids, ["demo"]);
  }
  const brackets = await readContents(save("brackets.jar", zip({ "META-INF/mods.toml": toml("[".repeat(200_000)) })));
  assert.equal(fit(brackets, on("1.21.5", FORGE)), "unknown");
  assert.ok(performance.now() - start < 5000);
  const huge = zip({ "fabric.mod.json": JSON.stringify({ id: "huge", name: " ".repeat(17 * 1024 * 1024) }) });
  const contents = await readContents(save("huge.jar", huge));
  assert.deepEqual([contents.ids, contents.problem], [[], "Its mod information can't be read"]);
});

test("a file is checked in small pieces, however big it says it is", async () => {
  const part = Buffer.alloc(64 * 1024 * 1024);
  const [packed, parts] = [deflateRawSync(part, { finishFlush: 2 }), 8];
  const data = Buffer.concat([...Array<Buffer>(parts).fill(packed), deflateRawSync(Buffer.alloc(0))]);
  let crc = 0;
  for (let i = 0; i < parts; i++) crc = crc32(part, crc);
  const bomb = (size: number) => {
    const file = zip({ "a.bin": data.toString("latin1") }, "latin1");
    const list = file.lastIndexOf("PK\x01\x02", undefined, "latin1");
    file.writeUInt16LE(8, list + 10);
    file.writeUInt32LE(crc, list + 16);
    file.writeUInt32LE(size, list + 24);
    return file;
  };
  const verify = (name: string, file: Buffer) => withZip(save(name, file), (z) => z.verify());
  let most = 0;
  const before = process.memoryUsage().arrayBuffers;
  const timer = setInterval(() => (most = Math.max(most, process.memoryUsage().arrayBuffers - before)), 5);
  try {
    await verify("big.zip", bomb(part.length * parts));
    await assert.rejects(verify("lies.zip", bomb(1000)), /damaged/);
  } finally {
    clearInterval(timer);
  }
  assert.ok(most < 128 * 1024 * 1024, `${most} bytes at once`);
  const three = zip({ a: "", b: "", c: "" });
  for (let at = three.indexOf("PK\x01\x02", 0, "latin1"); at >= 0; at = three.indexOf("PK\x01\x02", at + 1, "latin1"))
    three.writeUInt32LE(0xf0000000, at + 24);
  await assert.rejects(verify("endless.zip", three), /too large/);
});

test("downloads leave out broken files and copies, and group a release", async () => {
  save("a+1.21.5.jar", fabric("rel", "3.0.0+1.21.5"));
  save("a+1.21.8.jar", fabric("rel", "3.0.0+1.21.8", "~1.21.8"));
  save("a+1.21.5 (1).jar", fabric("rel", "3.0.0+1.21.5"));
  save("a.jar.crdownload", fabric("rel", "4.0.0"));
  raycast.preferences.downloads = folder;
  const downloads = await getDownloads();
  const release = downloads.filter((d) => d.contents.ids[0] === "rel");
  assert.equal(release.length, 2);
  assert.ok(!downloads.some((d) => /text|cut|crdownload/.test(d.path)));
  assert.equal(sameRelease(release[0], downloads).length, 2);
});

test("a changed file is read again", async () => {
  const path = save("changing.jar", fabric("one"));
  const first = await readDownload(path);
  save("changing.jar", fabric("another"));
  const second = await readDownload(path);
  assert.notEqual(first.hash, second.hash);
  assert.deepEqual(second.contents.ids, ["another"]);
});

test("a modpack lists its mods from Modrinth, without the ones for servers", async () => {
  const file = (id: string, client = "required") => ({
    env: { client },
    downloads: [`https://cdn.modrinth.com/data/${id}/versions/v1/${id}.jar`],
  });
  const index = {
    name: "Pack",
    dependencies: { minecraft: "1.21.5", "fabric-loader": "0.16.0" },
    files: [
      file("AAA"),
      file("BBB", "unsupported"),
      { downloads: ["https://github.com/a/b/releases/download/1/c.jar"] },
    ],
  };
  const path = save("pack.mrpack", zip({ "modrinth.index.json": JSON.stringify(index) }));
  assert.deepEqual(await readPack(path), {
    name: "Pack",
    minecraft: "1.21.5",
    loader: "fabric",
    projects: ["AAA"],
    elsewhere: 1,
  });
  await assert.rejects(readPack(save("other.mrpack", zip({ "a.txt": "" }))), /not a Modrinth modpack/);
});

test("the store description fits in a search result", () => {
  const { description } = JSON.parse(readFileSync("package.json", "utf8")) as { description: string };
  assert.ok(description.length >= 50 && description.length <= 155, `${description.length} characters`);
});
