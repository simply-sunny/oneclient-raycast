import assert from "node:assert/strict";
import { existsSync, mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { environment } from "@raycast/api";
import { isUnusable, runCli } from "../src/cli";
import { copyRedacted, uploadLog } from "../src/copy";
import { buildArgs, isRisky, parseHelp } from "../src/commands";
import { looksLikeLink, parseLink } from "../src/links";
import { tail } from "../src/logs";
import { safeMarkdown } from "../src/markdown";
import { inOrder } from "../src/packages";
import { bestFirst, searchProjects } from "../src/projects";
import { redact } from "../src/redact";
import { countStats, duration, escape } from "../src/stats";
import { inTurn } from "../src/turn";
import { raycast } from "./raycast-api";

test("names with brackets do not turn into formulas", () => {
  assert.doesNotMatch(safeMarkdown("Zoomify (Zoom) [EMF]"), /[\\()[\]]/);
});

test("search puts the name you typed first, then the most downloaded", () => {
  const project = (name: string, downloads: number, slug = name) => ({ name, slug, downloads });
  const order = (query: string, ...projects: ReturnType<typeof project>[]) =>
    bestFirst(projects, query).map(({ name }) => name);
  assert.deepEqual(
    order(
      "fabulously optimized",
      project("OverAllPVP", 4385),
      project("Fabulously Optimized for PVP", 582),
      project("Fabulously Optimized", 20483839),
    ),
    ["Fabulously Optimized", "Fabulously Optimized for PVP", "OverAllPVP"],
  );
  assert.deepEqual(order("xaeros minimap", project("Minimap", 9), project("Xaero's Minimap", 5)), [
    "Xaero's Minimap",
    "Minimap",
  ]);
  assert.deepEqual(order("jei", project("JEI Addon", 9), project("Just Enough Items", 5, "jei")), [
    "Just Enough Items",
    "JEI Addon",
  ]);
});

test("a log can be copied without the CLI, after a warning if a name may stay in it", async () => {
  raycast.preferences.cli = "/nowhere";
  const copy = (name: boolean) => copyRedacted("line", async () => "hello", { name, computer: false });
  try {
    await copy(true);
    assert.deepEqual([raycast.copied, raycast.asked.length], [["hello"], 0]);
    raycast.answer = false;
    await copy(false);
    assert.deepEqual([raycast.copied.length, raycast.asked.length], [1, 1]);
    raycast.answer = true;
    await copy(false);
    assert.equal(raycast.copied.length, 2);
    assert.doesNotMatch(raycast.toasts.at(-1)!.title, /without your (player )?name/);
  } finally {
    delete raycast.preferences.cli;
  }
});

test("a log is only uploaded without the CLI after a warning", async (t) => {
  raycast.preferences.cli = "/nowhere";
  const post = t.mock.method(globalThis, "fetch", async () => Response.json({ url: "https://mclo.gs/x" }));
  const read = async () => "hello";
  try {
    raycast.answer = false;
    assert.deepEqual([await uploadLog("a.log", read), post.mock.callCount()], [false, 0]);
    raycast.answer = true;
    assert.deepEqual([await uploadLog("a.log", read), post.mock.callCount()], [true, 1]);
    assert.equal(raycast.copied.at(-1), "https://mclo.gs/x");
    assert.deepEqual(await Promise.all([uploadLog("a.log", read), uploadLog("a.log", read)]), [true, false]);
    assert.equal(raycast.toasts.at(-1)!.shown, 1);
    assert.equal(post.mock.callCount(), 2);
    assert.deepEqual(await Promise.all([uploadLog("a.log", read), uploadLog("b.log", read)]), [true, true]);
    assert.equal(post.mock.callCount(), 4);
  } finally {
    raycast.answer = true;
    delete raycast.preferences.cli;
  }
});

test("a downloaded CLI that may not run yet says so", async () => {
  const cli = join(environment.supportPath, "oneclient-cli-darwin-aarch64");
  writeFileSync(cli, "", { mode: 0o644 });
  raycast.preferences.cli = cli;
  try {
    await assert.rejects(runCli(["ps"]), (error) => isUnusable(error) && /chmod \+x/.test((error as Error).message));
  } finally {
    delete raycast.preferences.cli;
  }
});

test("links", () => {
  const type = (url: string) => {
    const link = parseLink(url);
    return link?.type;
  };
  assert.equal(type("https://modrinth.com/mod/sodium"), "page");
  assert.equal(type("https://www.curseforge.com/minecraft/mc-mods/jei"), "page");
  assert.equal(type("https://example.com/files/My%20Mod.jar?x=1"), "file");
  assert.equal(type("https://github.com/a/b/releases/download/v1/x.jar"), undefined);
  assert.equal(type("https://github.com/a/b"), undefined);
  assert.equal(type("http://example.com/x.jar"), undefined);
  assert.equal(type("file:///etc/x.jar"), undefined);
  assert.equal(type("sodium"), undefined);
});

test("a link that can't be used is never sent as a search", async () => {
  const links = [
    "https://github.com/a/private/actions?token=abc",
    "http://example.com/x.jar",
    "look at https://example.com/x",
    "example.com/files?key=abc",
    "localhost:3000/x?token=abc",
    "10.0.0.1:8080/x",
    "www.example.com",
    "file:///Users/me/x.jar",
  ];
  raycast.preferences.cli = "/nowhere";
  try {
    for (const link of links) {
      assert.ok(looksLikeLink(link), link);
      for (const provider of ["modrinth", "curseforge"] as const) {
        assert.deepEqual(await searchProjects(provider, link), []);
      }
    }
    await assert.rejects(searchProjects("modrinth", "sodium"), /CLI/);
  } finally {
    delete raycast.preferences.cli;
  }
  for (const words of ["sodium", "Create: Steam 'n' Rails", "Mr. Crayfish", "fabric 1.21.1/1.21.4", "and/or"])
    assert.ok(!looksLikeLink(words), words);
});

test("a log hides a player who is no longer signed in", () => {
  const id = "0123456789abcdef0123456789abcdef";
  const log = `--username, OldName, --uuid, ${id}\n<OldName> hi\nUUID of player OldName is ${id}`;
  assert.doesNotMatch(redact(log, [], {}, []), /OldName|0123/);
  assert.match(redact(log, [], { name: true }, []), /<OldName> hi/);
});

test("a log hides every form of a player and their addresses", () => {
  const dashed = "01234567-89ab-cdef-0123-456789abcdef";
  const plain = dashed.replaceAll("-", "");
  const hide = (log: string) => redact(log, [], {}, ["Bob Smith"]);
  for (const id of [dashed, plain])
    assert.equal(hide(`--uuid ${id}\n${dashed} ${plain}`), "--uuid [censored]\n[censored] [censored]");
  const joined = `Setting user: §aOldName\n<OldName> hi\nUUID of player OldName is ${dashed}`;
  assert.doesNotMatch(hide(joined), /OldName|0123/);
  assert.equal(redact("<OldName> hi", [], {}, [], joined), "<[censored]> hi");
  assert.equal(hide("Setting user: null\nx is null"), "Setting user: null\nx is null");
  assert.equal(hide("in C:\\Users\\Bob Smith\nnext"), "in C:\\Users\\[censored]\nnext");
  const joins = "Bo[/203.0.113.7:5000] logged in, Connecting to 203.0.113.7, 25565, /[2001:db8:0:0:0:0:0:1%0]:5000";
  assert.doesNotMatch(hide(joins), /203\.|2001/);
});

test("a log hides every kind of sign-in secret", () => {
  const secrets = [
    "Authorization: Bearer S3CRET.opaque/a+b==",
    "authorization=[Bearer S3CRET]",
    "Authorization: XBL3.0 x=S3CRET;S3CRET",
    '{"Authorization":"Basic S3CRET=="}',
    "sent with bearer S3CRET",
    '{"access_token":"S3CRET","refresh_token" : "a\\"S3CRET", "expires_in":3600}',
    String.raw`body {\"access_token\":\"S3CRET\",\"x\":1}`,
    "accessToken='S3CRET S3CRET'",
    "id_token=S3CRET&state=1",
    "GET https://example.com/cb?code=S3CRET&key=S3CRET",
    '"client_secret": "S3CRET',
    "password: S3CRET",
    "Set-Cookie: session=S3CRET; Path=/; id=S3CRET",
    'Cookie: a="S3CRET"; b=S3CRET',
    "https://me:S3CRET@example.com/x",
    "--accessToken, S3CRET, --version, 1.21",
    "--accessToken=S3CRET",
    "--password S3CRET --proxyPass S3CRET",
    "https://example.com/a.jar?X-Amz-Credential=S3CRET&X-Amz-Signature=S3CRET",
    "(Session ID is token:S3CRET:S3CRET)",
    '{\n  "refresh_token":\n    "S3CRET",\n  "x": 1\n}',
    '{\r\n  "refresh_token"\r\n:\r\n"S3CRET"}',
    String.raw`{\"refresh_token\":\n  \"S3CRET\"}`,
    '{"tokens":["S3CRET","S3CRET"]}',
    '{"tokens": [\n  "S3CRET",\n  "S3CRET"\n]}',
    '{"token":{"value":"S3CRET"}}',
    '{"tokens":[{"v":"S3CRET"},{"v":"S3CRET"}]}',
    '{"token": {\n  "a": {"b": "}"},\n  "value": "S3CRET"\n}}',
    String.raw`{\"tokens\":[{\"v\":\"S3CRET\"},{\"v\":\"S3CRET\"}]}`,
    "tokens=[S3CRET, S3CRET]",
    "body=%7B%22token%22%3A%20%22S3CRET%22%7D",
    "to=https%253A%252F%252Fexample.com%253Fsig%253DS3CRET",
    '{"Authorization":\n  "Basic S3CRET"}',
    '{"Set-Cookie": [\n  "a=S3CRET; Path=/",\n  "b=S3CRET"\n]}',
    '{"sessionId":"S3CRET","device_code":"S3CRET","RpsTicket":"d=S3CRET"}',
    "https://example.com/a?X-Amz-Security-Token=S3CRET&sig=S3CRET&Signature=S3CRET&X-Goog-Signature=S3CRET",
    "https://example.com/a?v=1&amp;X-Amz-Signature=S3CRET&amp;sig=S3CRET",
    String.raw`{"url":"https://example.com/a?v\u003d1\u0026sig\u003dS3CRET\u0026X-Amz-Signature\u003dS3CRET"}`,
    "to=https%3A%2F%2Fexample.com%2Fa%3Fv%3D1%26sig%3DS3CRET%26X-Amz-Signature%3DS3CRET",
    '{"X-Amz-Signature":\n"S3CRET","x-amz-security-token":"S3CRET"}',
    "https://cdn.discordapp.com/a.png?ex=1&is=2&hm=S3CRET&",
    '"private_key":"-----BEGIN RSA PRIVATE KEY-----\\nS3CRET"',
    "api_key:\n  S3CRET",
    "tokens:\n  - S3CRET\n  - S3CRET\n",
    'secrets: [\n  "S3CRET",\n  "S3CRET"\n]',
    "Authorization: Basic\n S3CRET",
    "Bearer\nS3CRET",
    "--password\nS3CRET",
    "x-api-key: S3CRET S3CRET",
    '{"session": "S3CRET"}',
    "https://example.com/cb?code_verifier=S3CRET&pwd=S3CRET&pass=S3CRET&session=S3CRET",
    "to=https%3A%2F%2Fme%3AS3CRET%40example.com%2Fa",
    String.raw`{"token"\u003a"S3CRET",\u0022secret\u0022\u003a\u0022S3CRET\u0022}`,
    String.raw`{"args":"[\"--accessToken\",\"S3CRET\",\"--password\",\"S3CRET\"]"}`,
    "['--access_token', 'S3CRET', '--password', 'S3CRET S3CRET']",
    "[--password, S3CRET, --session_id, S3CRET] --access-key S3CRET",
    '--password "S3CRET S3CRET"',
    "-Dhttp.proxyPass=S3CRET {accessKey=S3CRET, secret_key=S3CRET, xuid=S3CRET}",
    "XBL3.0 x=S3CRET;S3CRET",
    "https://discord.com/api/webhooks/123/S3CRET-a_b",
    String.raw`https:\/\/me:S3CRET@example.com\/x`,
    `failed with $2a$10$S3CRET${"a".repeat(30)}`,
    `M${"T".repeat(23)}.S3CRET.${"a".repeat(30)}`,
    "signed in as S3CRET.name+x@example.co.uk",
    `ghp_S3CRET${"a".repeat(20)} mrp_S3CRET${"a".repeat(20)}`,
    "-----BEGIN PRIVATE KEY-----\nS3CRET\nS3CRET\n-----END PRIVATE KEY-----",
  ];
  for (const line of secrets) {
    const safe = redact(line, [], {}, []);
    assert.doesNotMatch(safe, /S3CRET/, safe);
    assert.match(safe, /\[censored\]/);
  }
  const plain = [
    '{"expires_in":3600,"token_type":"Bearer"}',
    "[12:00:01] [Render thread/INFO]: Loaded 12 tokens, tokenizer ready",
    "at net.minecraft.class_310.method_1514(class_310.java:888) ~[client.jar:?]",
    "Downloading https://cdn.modrinth.com/data/a/x.jar?v=1",
    "java.base@21.0.1/java.lang.Thread.run(Unknown Source) sodium-fabric@0.6.13+mc1.21.jar a.b.C@1f2e3d",
    "Using mixins.json:Foo@1.2.3.jar on /127.0.0.1:25565, version 1.2.3.4",
    "at someverylongpackagename12.client.AnEvenLongerClassNameForThisTest(A.java:1)",
    "Unexpected token:\n[12:00:01] [main/INFO]: Loaded",
    "Unexpected token:\n\tat a.b(C.java:1)",
  ];
  for (const line of plain) assert.equal(redact(line, [], {}, []), line);
  const trace = "\n\tat a.b(C.java:1)\n[12:00:01] [main/INFO]: Loaded";
  for (const line of ["Unexpected token: [", "Unexpected token: {"])
    assert.ok(redact(line + trace, [], {}, []).endsWith(trace));
  assert.equal(redact('{"tokens":["S3CRET"],"x":1}' + trace, [], {}, []), '{"tokens":[censored],"x":1}' + trace);
  for (const next of ["\n[12:00:01] [main/INFO]: Loaded", "\nCaused by: x", "\n\tat a.b(C.java:1)"])
    assert.equal(redact('{"token": ["S3CRET", "b"' + next, [], {}, []), '{"token": [censored]' + next);
  const started = Date.now();
  redact(`${"a-token".repeat(300_000)}\n${"\\".repeat(200_000)}`, [], {}, []);
  for (const part of [
    '"token":[',
    '"token":"',
    "token\\",
    '"token" ',
    "&key",
    "x-amz-",
    "-",
    '"token":{',
    "token:\n",
    "token: [\n",
    "%3A%2F%2F",
  ])
    redact(part.repeat(20_000), [], {}, []);
  for (const part of ["a.", "a@", "a@b.", "/[1:", "M-", "--uuid\\", "UUID of player "])
    redact(part.repeat(50_000), [], {}, []);
  redact(Array.from({ length: 20_000 }, () => "Setting user: SamePlayer\n").join(""), [], {}, []);
  redact(`"token${"\\".repeat(200_000)}"token"${" ".repeat(200_000)}`, [], {}, []);
  assert.ok(Date.now() - started < 2000);
});

test("hiding a short or missing name leaves the other words alone", () => {
  const hide = (name: string, text: string) => redact(text, [{ name, id: "0".repeat(32) }], {}, []);
  assert.equal(hide("", "hello world"), "hello world");
  assert.equal(hide("red", "<Red> rendered shared secret=1"), "<[censored]> rendered shared secret=[censored]");
  for (const before of ["\\n", "§a", "%20"]) assert.equal(hide("red", `${before}Red`), `${before}[censored]`);
  assert.equal(hide("Player", "PlayerWorld"), "[censored]World");
  assert.equal(redact("on Home-Desktop", [], {}, ["Home-Desktop.local"]), "on [censored]");
});

test("a name with hidden characters does not break a picture", () => {
  assert.equal(escape("Nice\u0001 <Mod>\u0000 & more"), "Nice  &lt;Mod>  &amp; more");
});

const HELP = `Do a thing to a cluster

Usage: oneclient cluster <CLUSTER> thing [OPTIONS] --version <MC_VERSION> <NAME>

Arguments:
  <NAME>
          

Options:
  -V, --version <MC_VERSION>
          Minecraft version, e.g. 1.21.5

  -l, --loader <LOADER>
          [default: vanilla]
          [possible values: vanilla, forge]

  -k, --kind <KIND>
          Possible values:
          - oneclient: OneClient's curated setup
          - vanilla

  -t, --tag <TAGS>
          

      --dedicated
          Its own game folder

  -y, --yes
          Do not ask for confirmation

  -h, --help
          Print help
`;

test("a command's help becomes a form and its arguments", () => {
  const parsed = parseHelp(["cluster", "thing"], HELP);
  assert.ok("command" in parsed);
  const { command } = parsed;
  assert.equal(command.about, "Do a thing to an instance");
  assert.deepEqual(
    command.fields.map((f) => [f.name, f.type, f.required, f.multiple, f.choices.length, f.initial]),
    [
      ["name", "text", true, false, 0, undefined],
      ["version", "text", true, false, 0, undefined],
      ["loader", "choice", false, false, 2, "vanilla"],
      ["kind", "choice", false, false, 2, undefined],
      ["tag", "text", false, true, 0, undefined],
      ["dedicated", "checkbox", false, false, 0, undefined],
    ],
  );
  assert.ok(isRisky(command));
  const values = { "field-0": "-odd; name", "field-1": "1.21.5", "field-4": "a\n\nb c", "field-5": true };
  assert.deepEqual(buildArgs(command, 3, values), [
    ...[
      "cluster",
      "3",
      "thing",
      "--version=1.21.5",
      "--tag=a",
      "--tag=b c",
      "--dedicated",
      "--yes",
      "--",
      "-odd; name",
    ],
  ]);
  assert.throws(() => buildArgs(command, 3, {}), /Fill in name/);
  const risky = (path: string) => isRisky({ path: path.split(" "), about: "", fields: [], asks: false });
  for (const path of [
    "world datapack add",
    "share cloud resolve",
    "share pull",
    "modpack add",
    "sync",
    "folder dedicated",
  ])
    assert.ok(risky(`cluster ${path}`), path);
  assert.ok(!risky("cluster package add") && !risky("cluster info"));
});

test("stats count like OneClient does", () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 5, day, hour, minute).toISOString();
  const session = (from: string, to: string | null) => ({ started_at: from, ended_at: to });
  const sessions = [
    session(at(1, 10), at(1, 11)),
    session(at(3, 23), at(4, 1, 30)),
    session(at(5, 9), at(5, 9)),
    session(at(6, 9), null),
  ];
  const stats = countStats(sessions, 6, new Date(2026, 5, 6, 12));
  assert.deepEqual(
    [stats.total, stats.sessions, stats.longest, stats.streak, stats.bestStreak],
    [12600, 2, 9000, 3, 3],
  );
  assert.deepEqual(
    stats.daily.map((d) => [d.seconds, d.sessions]),
    [
      [3600, 1],
      [0, 0],
      [3600, 1],
      [5400, 1],
      [0, 0],
      [0, 0],
    ],
  );
  const short = countStats(sessions, 3, new Date(2026, 5, 6, 12));
  assert.deepEqual([short.total, short.sessions, short.longest, short.bestStreak], [12600, 1, 5400, 3]);
  assert.deepEqual([59, 960, 47400, 194400].map(duration), ["0m", "16m", "13h 10m", "2d 6h"]);
});

test("only one waiter takes over a lock that was left behind", async () => {
  const lock = join(environment.supportPath, "launching");
  for (let round = 0; round < 3; round++) {
    mkdirSync(lock);
    utimesSync(lock, 0, 0);
    let [inside, most, done] = [0, 0, 0];
    const work = async () => {
      most = Math.max(most, ++inside);
      await new Promise((next) => setTimeout(next, 5));
      inside--;
      done++;
    };
    await Promise.all(Array.from({ length: 4 }, () => inTurn(work, () => {})));
    assert.deepEqual([most, done, existsSync(lock)], [1, 4, false]);
  }
});

test("a lock whose owner only slept is not taken over", async () => {
  const lock = join(environment.supportPath, "launching");
  const order: string[] = [];
  const first = inTurn(
    async () => {
      utimesSync(lock, 0, 0);
      await new Promise((next) => setTimeout(next, 4000));
      order.push("first done");
    },
    () => {},
  );
  await new Promise((next) => setTimeout(next, 100));
  await Promise.all([
    first,
    inTurn(
      async () => order.push("second"),
      () => {},
    ),
  ]);
  assert.deepEqual([order, existsSync(lock)], [["first done", "second"], false]);
});

test("a lock that was taken over is not removed by its old owner", async () => {
  const lock = join(environment.supportPath, "launching");
  await inTurn(
    async () => mkdirSync(join(lock, "taken over")),
    () => {},
  );
  assert.ok(existsSync(lock));
  rmSync(lock, { recursive: true });
  await inTurn(
    async () => {
      renameSync(lock, `${lock} old`);
      mkdirSync(lock);
    },
    () => {},
  );
  assert.ok(existsSync(lock));
  rmSync(lock, { recursive: true });
});

test("changes run one after another, also after one fails", async () => {
  const order: string[] = [];
  const work = (name: string, ms: number) => async () => {
    order.push(`${name} starts`);
    await new Promise((next) => setTimeout(next, ms));
    order.push(`${name} ends`);
    if (name === "a") throw new Error("no");
  };
  await Promise.allSettled([inOrder(work("a", 20)), inOrder(work("b", 1))]);
  assert.deepEqual(order, ["a starts", "a ends", "b starts", "b ends"]);
});

test("changes wait for the ones in another window", async () => {
  const lock = join(environment.supportPath, "changing");
  mkdirSync(lock);
  let changed = false;
  const change = inOrder(async () => {
    changed = existsSync(lock);
  });
  await new Promise((next) => setTimeout(next, 500));
  assert.equal(changed, false);
  rmSync(lock, { recursive: true });
  await change;
  assert.deepEqual([changed, existsSync(lock)], [true, false]);
});

test("an old log that is gone or cut off is an error, not a crash", async () => {
  await assert.rejects(tail("/nowhere/old.log.gz"), /ENOENT/);
  const cut = join(environment.supportPath, "cut.log.gz");
  const whole = gzipSync("one\ntwo\n");
  writeFileSync(cut, whole);
  assert.deepEqual(
    (await tail(cut)).map((line) => line.text),
    ["one", "two"],
  );
  writeFileSync(cut, whole.subarray(0, -6));
  await assert.rejects(tail(cut));
});
