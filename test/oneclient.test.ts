/** Runs the real CLI. Needs a disposable OneClient, see run.sh, and never touches the one that is installed. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { oneclient } from "../src/cli";
import { getCommands } from "../src/commands";
import { readDownload } from "../src/downloads";
import { getRunning, kill, stop } from "../src/games";
import { findClash, runInstall } from "../src/install-form";
import { install, Job, warnings } from "../src/installer";
import { getInstances, Instance } from "../src/instances";
import { Kind } from "../src/jar";
import { lastPlayer, launch, offerRestart, relaunch } from "../src/launch";
import { getLogs } from "../src/logs";
import {
  addPackage,
  conflicts,
  Content,
  getContent,
  getLastInstall,
  record,
  remove,
  replace,
  turnOff,
  turnOn,
  undoInstall,
} from "../src/packages";
import { fetchPack, getPackMods, readPack } from "../src/packs";
import { databasePath, gameDir } from "../src/paths";
import { searchProjects } from "../src/projects";
import { fabric, save, zip } from "./files";
import { raycast } from "./raycast-api";

const enabled = !!process.env.ONECLIENT_TEST_HOME;
const run = `t${Date.now()}`;
let one: Instance;
let two: Instance;

const mod = async (id: string | string[], version: string, minecraft?: string) =>
  readDownload(save(`${[id].flat()[0]} ${version}.jar`, fabric(id, version, minecraft)));
const job = (download: Job["download"], instance: Instance, more: Partial<Job> = {}): Job => ({
  download,
  instance,
  kind: "mod" as Kind,
  ...more,
});
const named = async (id: string, instance = one) =>
  (await getContent([instance])).filter((c) => c.ids.includes(id) || c.file === id);
const versionsOn = async (id: string, instance = one) =>
  (await named(id, instance)).filter((c) => c.enabled).map((c) => c.version);
const activeFiles = (id: string, instance = one) =>
  execFileSync("ls", [join(gameDir(instance.folder_name, instance.kind), "mods")], { encoding: "utf8" })
    .split("\n")
    .filter((f) => f.includes(id));

test("oneclient", { skip: !enabled && "set ONECLIENT_TEST_HOME" }, async (t) => {
  before(async () => {
    assert.equal(process.env.HOME, process.env.ONECLIENT_TEST_HOME);
    for (const name of [`${run} one`, `${run} two`]) {
      await oneclient("clusters", "create", "--version", "1.21.5", "--loader", "fabric", "--dedicated", name);
    }
    const instances = await getInstances();
    [one, two] = ["one", "two"].map((n) => instances.find((i) => i.name === `${run} ${n}`)!);
  });

  await t.test("installs, and replaces another build of the same mod", async () => {
    const [v1, v2] = [await mod("alpha", "1.0.0"), await mod("alpha", "2.0.0")];
    await install(job(v1, one), await getContent([one]));
    assert.deepEqual(await versionsOn("alpha"), ["1.0.0"]);
    await install(job(v2, one), await getContent([one]));
    assert.deepEqual(await versionsOn("alpha"), ["2.0.0"]);
    // The old build is kept, outside of the folder the game reads.
    const old = (await named("alpha")).find((c) => c.version === "1.0.0")!;
    assert.ok(existsSync(old.path) && !old.enabled);
    if (existsSync(join(gameDir(one.folder_name, one.kind), "mods"))) assert.ok(activeFiles("alpha").length <= 1);
    assert.deepEqual(await versionsOn("alpha", two), []);
  });

  await t.test("going back turns the newer build off", async () => {
    const all = await getContent([one]);
    await turnOn(
      all.find((c) => c.version === "1.0.0" && c.ids[0] === "alpha")!,
      all,
    );
    assert.deepEqual(await versionsOn("alpha"), ["1.0.0"]);
    // Installing a file that is there but off turns it on again.
    await install(job(await mod("alpha", "2.0.0"), one), await getContent([one]));
    assert.deepEqual(await versionsOn("alpha"), ["2.0.0"]);
  });

  await t.test("a failed replacement brings the old build back", async () => {
    const [old] = (await named("alpha")).filter((c) => c.enabled);
    await assert.rejects(
      replace(one, [old.hash!], "0000", () =>
        oneclient("cluster", String(one.id), "package", "import", "/no/such.jar"),
      ),
    );
    assert.deepEqual(await versionsOn("alpha"), ["2.0.0"]);
  });

  await t.test("a damaged file changes nothing", async () => {
    const good = fabric("alpha", "3.0.0");
    const download = await readDownload(save("damaged.jar", good));
    good[good.indexOf("alpha")]++;
    writeFileSync(download.path, good);
    await assert.rejects(install(job(download, one), await getContent([one])), /damaged/);
    assert.deepEqual(await versionsOn("alpha"), ["2.0.0"]);
  });

  await t.test("something else can be replaced by hand", async () => {
    const [old] = (await named("alpha")).filter((c) => c.enabled);
    await install(job(await mod("beta", "1.0.0"), one, { replaces: [old] }), await getContent([one]));
    assert.deepEqual([await versionsOn("alpha"), await versionsOn("beta")], [[], ["1.0.0"]]);
  });

  await t.test("warns about the wrong version and about mods that go missing", async () => {
    await install(job(await mod(["gamma", "delta"], "1.0.0"), one), await getContent([one]));
    // Fabric mods have one id each, so a jar with several is written by hand here.
    const installed = await getContent([one]);
    const next = await mod("gamma", "2.0.0", "~1.20.1");
    assert.equal(conflicts(["gamma"], next.hash, one, installed).length, 1);
    const found = warnings([job(next, one)], installed).join("\n");
    assert.match(found, /made for Fabric ~1\.20\.1/);
    assert.match(found, /loses delta/);
    raycast.answer = false;
    assert.equal(await runInstall([job(next, one)]), undefined);
    raycast.answer = true;
    assert.deepEqual(await versionsOn("gamma"), ["1.0.0"]);
  });

  await t.test("a batch reports each target, and one failure does not stop the rest", async () => {
    const download = await mod("epsilon", "1.0.0");
    const gone = { ...two, id: 999999, name: "Gone" };
    const results = await runInstall([job(download, one), job(download, gone), job(download, two)]);
    assert.deepEqual(
      results!.map((r) => !!r.error),
      [false, true, false],
    );
    assert.match(raycast.toasts.at(-1)!.message ?? "", /1 of 3 failed/);
    assert.deepEqual([await versionsOn("epsilon"), await versionsOn("epsilon", two)], [["1.0.0"], ["1.0.0"]]);
    assert.ok(findClash([job(download, one), job(await mod("epsilon", "2.0.0"), one)]));
    assert.equal(findClash([job(download, one), job(await mod("epsilon", "2.0.0"), two)]), undefined);
  });

  await t.test("packs, shaders, and data packs in a world", async () => {
    const pack = await readDownload(save("pack.zip", zip({ "pack.mcmeta": "{}", "assets/a": run })));
    await install(job(pack, one, { kind: "resourcepack" }), []);
    const shader = await readDownload(save("shader.zip", zip({ "shaders/a.fsh": run })));
    await install(job(shader, one, { kind: "shader" }), []);
    const kinds = (await getContent([one])).filter((c) => c.enabled).map((c) => c.kind);
    assert.ok(kinds.includes("resourcepack") && kinds.includes("shader"));

    const world = join(gameDir(one.folder_name, one.kind), "saves", "My World");
    mkdirSync(world, { recursive: true });
    writeFileSync(join(world, "level.dat"), "");
    const data = (text: string) => zip({ "pack.mcmeta": "{}", "data/a": text });
    const into = { kind: "datapack" as const, world: "My World" };
    await install(job(await readDownload(save("data.zip", data("1"))), one, into), await getContent([one]));
    const next = await readDownload(save("data.zip", data("2")));
    const installed = await getContent([one]);
    assert.match(warnings([job(next, one, into)], installed).join(), /moves from My World to the Trash/);
    await install(job(next, one, into), installed);
    assert.deepEqual(readFileSync(join(world, "datapacks", "data.zip")), data("2"));
  });

  await t.test("turning off and deleting", async () => {
    const [content] = await named("epsilon", two);
    await turnOff(content, [content.hash!]);
    assert.deepEqual(await versionsOn("epsilon", two), []);
    raycast.answer = false;
    assert.equal(await remove([content]), false);
    assert.equal((await named("epsilon", two)).length, 1);
    raycast.answer = true;
    await remove([content]);
    assert.match(raycast.asked.at(-1)!.title, new RegExp(`Mod epsilon 1.0.0 from ${run} two`));
    assert.equal((await named("epsilon", two)).length, 0);
    assert.equal((await named("epsilon")).length, 1);
  });

  await t.test("deletes every build of a mod at once, and nothing else", async () => {
    for (const version of ["1.0.0", "2.0.0"])
      await install(job(await mod("nu", version), two), await getContent([two]));
    await install(job(await mod("xi", "1.0.0"), two), await getContent([two]));
    const builds = await named("nu", two);
    assert.equal(builds.length, 2);
    await remove(builds, "Nu");
    assert.match(raycast.asked.at(-1)!.title, /^Delete Nu from /);
    assert.match(raycast.asked.at(-1)!.message!, /1\.0\.0 \(off\)/);
    assert.deepEqual(await named("nu", two), []);
    assert.deepEqual(await versionsOn("xi", two), ["1.0.0"]);
    assert.ok(builds.every((b) => !existsSync(b.path)));
  });

  await t.test("replacing keeps only the last old build", async () => {
    await install(job(await mod(["pi", "rho"], "0.1.0"), two), await getContent([two]));
    const pair = (await named("pi", two))[0];
    await turnOff(pair, [pair.hash!]);
    for (const version of ["1.0.0", "2.0.0", "3.0.0"])
      await install(job(await mod("pi", version), two), await getContent([two]));
    const builds = (await named("pi", two)).map((c) => `${c.version} ${c.enabled ? "on" : "off"}`);
    // The one with another mod in it is no older build of this one.
    assert.deepEqual(builds.sort(), ["0.1.0 off", "2.0.0 off", "3.0.0 on"]);
    // Going back to it by installing its file loses neither.
    await install(job(await mod("pi", "2.0.0"), two), await getContent([two]));
    assert.deepEqual((await named("pi", two)).map((c) => c.version).sort(), ["0.1.0", "2.0.0", "3.0.0"]);
    assert.deepEqual(await versionsOn("pi", two), ["2.0.0"]);
  });

  await t.test("the last install can be undone", async () => {
    const last = async () => getLastInstall(two, await getContent([two]));
    await runInstall([job(await mod("sigma", "1.0.0"), two)], []);
    await runInstall([job(await mod("sigma", "2.0.0"), two)], []);
    raycast.answer = false;
    assert.equal(await undoInstall(two, (await last())!), false);
    raycast.answer = true;
    assert.deepEqual(await versionsOn("sigma", two), ["2.0.0"]);
    await undoInstall(two, (await last())!);
    assert.match(raycast.asked.at(-1)!.message!, /Deletes .*2\.0\.0 from[\s\S]*Turns .*1\.0\.0 back on/);
    assert.deepEqual(
      (await named("sigma", two)).map((c) => [c.version, c.enabled]),
      [["1.0.0", true]],
    );
    assert.equal(await last(), undefined);

    // An install that changes nothing leaves nothing to undo, and a build that was off goes off again.
    await record([two], "Nothing", async () => {});
    assert.equal(await last(), undefined);
    const [build] = await named("sigma", two);
    await turnOff(build, [build.hash!]);
    await runInstall([job(await mod("sigma", "1.0.0"), two)], []);
    await undoInstall(two, (await last())!);
    assert.deepEqual(
      (await named("sigma", two)).map((c) => c.enabled),
      [false],
    );
  });

  await t.test("stopping asks first, then ends only that game", async () => {
    const games = [one, two].map((instance) => {
      const child = spawn("sleep", ["300"]);
      const started = execFileSync("ps", ["-o", "lstart=", "-p", String(child.pid)], { env: { LC_ALL: "C" } });
      const time = Date.parse(started.toString().trim()) / 1000;
      // Two games can't have the same start.
      const now = new Date(Date.now() + instance.id).toISOString();
      const columns = `cluster_id, pid, pid_started_at, started_at, ram_allocated_mb`;
      execFileSync("sqlite3", [
        databasePath(),
        `INSERT INTO game_sessions (${columns}) VALUES (${instance.id}, ${child.pid}, ${time}, '${now}', 1024)`,
      ]);
      return child;
    });
    try {
      const running = await getRunning();
      assert.deepEqual(running.map((g) => g.id).sort(), [one.id, two.id].sort());
      const game = running.find((g) => g.id === one.id)!;
      raycast.answer = false;
      await stop(game);
      assert.equal((await getRunning()).length, 2);
      raycast.answer = true;
      await stop(game);
      assert.match(raycast.asked.at(-1)!.title, new RegExp(`Stop ${run} one`));
      assert.deepEqual(
        (await getRunning()).map((g) => g.id),
        [two.id],
      );
      const asked = raycast.asked.length;
      raycast.preferences.confirmStop = false;
      await stop((await getRunning())[0]);
      assert.equal(raycast.asked.length, asked);
      assert.deepEqual(await getRunning(), []);
    } finally {
      games.forEach((g) => g.kill());
    }
  });

  await t.test("a launch says what it does, and can be cancelled at any point", async () => {
    // Stands in for the CLI, so no game starts. The launch takes a moment, then a process plays the game.
    const calls = join(process.env.HOME!, `${run} calls`);
    const pid = join(process.env.HOME!, `${run} pid`);
    const fake = join(process.env.HOME!, `${run} cli`);
    writeFileSync(
      fake,
      `#!/bin/bash
echo "$*" >> "${calls}"
case "$*" in
  "account list") printf 'Steve (default)  offline  00000000-0000-0000-0000-000000000001\\nAlex  offline  00000000-0000-0000-0000-000000000002\\n' ;;
  ps) ;;
  *bisect*) exit 0 ;;
  *outdated*) sleep 1 ;;
  *launch*)
    sleep 1
    sleep 60 >/dev/null 2>&1 &
    echo $! > "${pid}"
    started=$(date -j -f "%a %b %d %T %Y" "$(LC_ALL=C ps -o lstart= -p $! | xargs)" +%s)
    sqlite3 "${databasePath()}" "INSERT INTO game_sessions (cluster_id, started_at, ram_allocated_mb, pid, pid_started_at) VALUES (${one.id}, '$(date -u +%FT%T).$RANDOM+00:00', 1, $!, $started)" ;;
  *stop*) kill $(cat "${pid}") ;;
esac
`,
      { mode: 0o755 },
    );
    const called = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");
    raycast.preferences.cli = fake;
    raycast.preferences.updateMods = true;
    try {
      const start = (cancelOn?: string) => {
        const controller = new AbortController();
        const seen: string[] = [];
        const onStatus = (status: string) => {
          seen.push(status);
          if (status === cancelOn) setTimeout(() => controller.abort(), 200);
        };
        return launch(one, { onStatus, signal: controller.signal }).then(() => seen);
      };

      assert.deepEqual(await start("Checking for updates"), ["Checking for updates", "Cancelling"]);
      assert.doesNotMatch(called(), /launch/);
      assert.match(raycast.toasts.at(-1)!.title, /Cancelled launching/);

      assert.equal((await start("Opening Minecraft")).at(-1), "Cancelling");
      assert.match(called(), /launch --detach[\s\S]*stop/);
      assert.deepEqual(await getRunning(), []);

      assert.deepEqual(
        (await start()).filter((s) => !/OneClient|as soon/.test(s)),
        ["Checking for updates", "Starting", "Opening Minecraft"],
      );
      const [game] = await getRunning();
      assert.equal(game.id, one.id);

      // Restarting keeps the account it was played with, which is not always the default one.
      const toast = {} as Parameters<typeof offerRestart>[0];
      assert.equal(await offerRestart(toast, [two]), undefined);
      assert.equal(toast.primaryAction, undefined);
      assert.match((await offerRestart(toast, [two, one]))!, /^Restart .* one to use it$/);
      assert.match(toast.primaryAction!.title, /^Restart .* one$/);
      const flag = `INSERT INTO cluster_flags VALUES (${one.id}, 'last-account', '00000000-0000-0000-0000-000000000002')`;
      execFileSync("sqlite3", [databasePath(), flag]);
      raycast.answer = false;
      await relaunch(one);
      assert.equal((await getRunning())[0].pid, game.pid);
      raycast.answer = true;
      await relaunch(one);
      const [next] = await getRunning();
      assert.ok(next && next.pid !== game.pid);
      // With OneClient open, the default account is switched around the launch instead.
      assert.match(called().trim(), /account \S+2$|account use \S+2\n.*launch --detach\naccount use \S+1$/);
      await kill(next);
    } finally {
      delete raycast.preferences.cli;
      raycast.preferences.updateMods = false;
    }
  });

  await t.test("knows when OneClient would ask about the account", async () => {
    const [steve, alex] = ["1", "2"].map((n) => ({
      name: n,
      id: `00000000-0000-0000-0000-00000000000${n}`,
      isDefault: false,
    }));
    const flag = (key: string, value: string) =>
      execFileSync("sqlite3", [databasePath(), `INSERT INTO cluster_flags VALUES (${two.id}, '${key}', '${value}')`]);
    assert.equal(await lastPlayer(two, steve, [steve, alex]), undefined);
    flag("last-account", alex.id);
    assert.equal(await lastPlayer(two, steve, [steve, alex]), alex);
    assert.equal(await lastPlayer(two, alex, [steve, alex]), undefined);
    assert.equal(await lastPlayer(two, steve, [steve]), undefined);
    flag("skip-account-prompt", "");
    assert.equal(await lastPlayer(two, steve, [steve, alex]), undefined);
  });

  await t.test("searches Modrinth and CurseForge at the same time", async () => {
    const found = await Promise.all([searchProjects("modrinth", "sodium"), searchProjects("curseforge", "sodium")]);
    for (const projects of found) assert.ok(projects.some((p) => p.slug === "sodium"));
  });

  await t.test("installing from Modrinth takes the place of a build from a file", async () => {
    const local = await mod("zoomify", "0.0.1-local");
    await install(job(local, two), await getContent([two]));
    await record([two], "Zoomify", () => addPackage(two, "mr:zoomify"));
    const on = (await named("zoomify", two)).filter((c) => c.enabled);
    assert.equal(on.length, 1);
    assert.notEqual(on[0].hash, local.hash);
    const last = await getLastInstall(two, await getContent([two]));
    await undoInstall(two, last!);
    assert.deepEqual(await versionsOn("zoomify", two), ["0.0.1-local"]);
  });

  await t.test("adds what fits from a modpack, and says what does not", async () => {
    const { path, version } = await fetchPack("fabulously-optimized");
    assert.equal(version.version_type, "release");
    const pack = await readPack(path);
    assert.equal(pack.loader, "fabric");
    const mods = await getPackMods(pack.projects);
    assert.ok(mods.length > 20 && mods.some((m) => m.title === "Sodium"), `${mods.length}`);
    assert.deepEqual(await addPackage(two, "mr:lithium", "mr:nothing-has-this-name", "mr:ferrite-core"), [
      "mr:nothing-has-this-name",
    ]);
    assert.equal((await versionsOn("lithium", two)).length, 1);
    assert.equal((await versionsOn("ferritecore", two)).length, 1);
    await assert.rejects(addPackage(two, "mr:nothing-has-this-name"));
  });

  await t.test("reads every command of the CLI", async () => {
    const commands = await getCommands();
    const paths = commands.map((c) => c.path.join(" "));
    assert.ok(
      paths.includes("cluster rename") && paths.includes("clusters create") && paths.length > 90,
      `${paths.length}`,
    );
    assert.ok(!paths.some((p) => /bisect|log follow|^setup/.test(p)));
  });

  await t.test("logs of an instance that never ran", async () => {
    assert.deepEqual(await getLogs([two]), []);
  });
});

export type { Content };
