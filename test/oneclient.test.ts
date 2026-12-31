import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { cliPath, oneclient } from "../src/cli";
import { getCommands } from "../src/commands";
import { readDownload } from "../src/downloads";
import { getRunning, kill, stop } from "../src/games";
import { findClash, runInstall } from "../src/install-form";
import { confirmInstall, install, Job, warnings } from "../src/installer";
import { createInstance, getInstances, Instance } from "../src/instances";
import { Kind } from "../src/jar";
import { cancelLaunch, lastPlayer, launch, offerRestart, relaunch } from "../src/launch";
import { parseLink } from "../src/links";
import { getLogs } from "../src/logs";
import { addPackage, conflicts, Content, getContent, remove, replace, swap, turnOff, turnOn } from "../src/packages";
import { fetchPack, getPackMods } from "../src/packs";
import { databasePath, gameDir, instanceDir } from "../src/paths";
import { searchProjects } from "../src/projects";
import { fabric, save, zip } from "./files";
import { environment, raycast, stored } from "./raycast-api";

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

async function withCli(script: string, work: () => Promise<unknown>) {
  const cli = join(environment.supportPath, `cli ${Date.now()}`);
  writeFileSync(cli, `#!/bin/bash\nreal='${cliPath()}'\nonce='${cli}.once'\n${script}\nexec "$real" "$@"\n`);
  chmodSync(cli, 0o755);
  raycast.preferences.cli = cli;
  try {
    await work();
  } finally {
    delete raycast.preferences.cli;
  }
}
const BUSY = "echo 'error: another terminal is running a OneClient command, try again' >&2; exit 1";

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

  await t.test("something turned on since the list was read is not deleted", async () => {
    for (const id of ["tau", "phi"]) await install(job(await mod(id, "1.0.0"), two), await getContent([two]));
    for (const id of ["tau", "phi"]) await turnOff((await named(id, two))[0], [(await named(id, two))[0].hash!]);
    const off = [...(await named("tau", two)), ...(await named("phi", two))];
    assert.ok(off.every((c) => !c.enabled));
    await turnOn(off[1], await getContent([two]));
    await assert.rejects(remove(off, "2 turned off items"), /phi was turned on/);
    assert.deepEqual([(await named("tau", two)).length, await versionsOn("phi", two)], [1, ["1.0.0"]]);
    await remove([...(await named("tau", two)), ...(await named("phi", two))], "both");
    assert.deepEqual([...(await named("tau", two)), ...(await named("phi", two))], []);
  });

  await t.test("something turned on while the CLI is busy is not deleted", async () => {
    await install(job(await mod("psi", "1.0.0"), two), await getContent([two]));
    const [on] = await named("psi", two);
    await turnOff(on, [on.hash!]);
    const off = await named("psi", two);
    const turnOnFirst = `"$real" cluster ${two.id} package enable ${on.hash} > /dev/null`;
    await withCli(`if [ ! -e "$once" ]; then touch "$once"; ${turnOnFirst}; ${BUSY}; fi`, () =>
      assert.rejects(remove(off), /psi was turned on/),
    );
    assert.deepEqual(await versionsOn("psi", two), ["1.0.0"]);
    await withCli(`if [ ! -e "$once" ]; then touch "$once"; ${BUSY}; fi`, async () => remove(await named("psi", two)));
    assert.deepEqual(await named("psi", two), []);
  });

  await t.test("asks again when more instances would lose a mod than it said", async () => {
    await install(job(await mod("omega", "1.0.0"), two), await getContent([two]));
    const shared = (count: number) => `echo 'error: shared by ${count} clusters. Run again with --yes' >&2; exit 1`;
    const asked = raycast.asked.length;
    await withCli(
      `if [[ "$*" != *--yes* ]]; then
         echo x >> "$once"
         if [ "$(wc -l < "$once")" -eq 1 ]; then ${shared(2)}; else ${shared(3)}; fi
       fi`,
      async () => remove(await named("omega", two)),
    );
    assert.deepEqual(
      raycast.asked.slice(asked + 1).map((q) => q.message),
      ["shared by 2 clusters.", "shared by 3 clusters."],
    );
    assert.deepEqual(await named("omega", two), []);
  });

  await t.test("a link that can't turn the old mod off leaves things as they were", async () => {
    await install(job(await mod("old", "1.0.0"), two), await getContent([two]));
    const [old] = await named("old", two);
    const fresh = await mod("fresh", "1.0.0");
    await withCli(
      `if [[ "$*" == *"package add"* ]]; then exec "$real" cluster ${two.id} package import --kind mod '${fresh.path}'; fi
       if [[ "$*" == *"disable --force ${old.hash}"* ]]; then echo 'error: no' >&2; exit 1; fi`,
      () => assert.rejects(swap(old, { url: "https://modrinth.com/mod/fresh", kind: "mod" }), /no/),
    );
    assert.deepEqual([await versionsOn("old", two), await versionsOn("fresh", two)], [["1.0.0"], []]);
  });

  await t.test("a link that adds next to an old build never leaves both on, or both off", async () => {
    await install(job(await mod("pair", "1.0.0"), two), await getContent([two]));
    const [old] = await named("pair", two);
    const next = await mod("pair", "2.0.0");
    const added = `if [[ "$*" == *"package add"* ]]; then exec "$real" cluster ${two.id} package import --kind mod '${next.path}'; fi`;
    const oldOff = `[[ "$*" == *"disable --force ${old.hash}"* ]]`;
    await withCli(`${added}\nif ${oldOff}; then echo 'error: no' >&2; exit 1; fi`, () =>
      assert.rejects(addPackage(two, "mr:pair"), /^Error: no$/),
    );
    assert.deepEqual(await versionsOn("pair", two), ["1.0.0"]);
    const other = await mod("other", "1.0.0");
    await withCli(
      `${added.replace(next.path, other.path)}\nif ${oldOff}; then "$real" "$@"; echo 'error: closed' >&2; exit 1; fi`,
      () => swap(old, { url: "https://modrinth.com/mod/other", kind: "mod" }),
    );
    assert.deepEqual([await versionsOn("pair", two), await versionsOn("other", two)], [[], ["1.0.0"]]);
  });

  await t.test("a build that came on while the question was open is turned off too", async () => {
    const before = await getContent([two]);
    await install(job(await mod("late", "2.0.0"), two), before);
    await install(job(await mod("late", "3.0.0"), two), before);
    assert.deepEqual(await versionsOn("late", two), ["3.0.0"]);
    const both = await readDownload(save("both.jar", fabric(["late", "extra"], "4.0.0")));
    await install(job(both, two), await getContent([two]));
    await assert.rejects(install(job(await mod("late", "5.0.0"), two), before), /changed in the meantime/);
    assert.deepEqual(await versionsOn("late", two), ["4.0.0"]);
  });

  await t.test("a new instance is the one OneClient made", async () => {
    const made = await createInstance(`Pack #${one.id}`, "1.21.5", "fabric");
    assert.deepEqual([made.name, made.id === one.id], [`Pack #${one.id}`, false]);
    const long = await createInstance("🔥 A Modpack with a Long Name \\", "1.21.5", "fabric");
    assert.equal(long.name, "A Modpack with a Lon");
    assert.equal((await createInstance("🔥", "1.21.5", "fabric")).name, "Modpack");
  });

  await t.test("deleting from a shared folder names every instance that uses it", async () => {
    for (const name of [`${run} three`, `${run} four`])
      await oneclient("clusters", "create", "--version", "1.21.5", "--loader", "fabric", name);
    execFileSync("sqlite3", [
      databasePath(),
      `UPDATE clusters SET kind = 0 WHERE name IN ('${run} three', '${run} four')`,
    ]);
    const all = await getInstances();
    const [three, four] = ["three", "four"].map((n) => all.find((i) => i.name === `${run} ${n}`)!);
    for (const { folder_name } of [three, four])
      rmSync(join(instanceDir(folder_name), ".dedicated_directory"), { force: true });
    const world = join(gameDir(three.folder_name, three.kind), "saves", `${run} world`);
    assert.equal(gameDir(three.folder_name, three.kind), gameDir(four.folder_name, four.kind));
    mkdirSync(join(world, "datapacks"), { recursive: true });
    writeFileSync(join(world, "level.dat"), "");
    const pack = await readDownload(save("shared.zip", zip({ "pack.mcmeta": "{}", "data/a": "1" })));
    writeFileSync(join(world, "datapacks", "shared.zip"), "");
    const mine = (await getContent([three])).filter((c) => c.world === `${run} world`);
    raycast.answer = false;
    for (const content of mine) {
      assert.equal(await remove([content]), false);
      assert.match(raycast.asked.at(-1)!.message!, new RegExp(`lose it too: .*${run} four`));
      assert.doesNotMatch(raycast.asked.at(-1)!.message!, new RegExp(`${run} (one|two|three)`));
    }
    assert.equal(mine.length, 2);
    await confirmInstall([job(pack, three, { kind: "datapack", world: `${run} world` })], mine);
    assert.match(raycast.asked.at(-1)!.message!, new RegExp(`lose it too: .*${run} four`));
    const shared = mine.find((c) => c.kind === "datapack")!;
    const link = { url: "https://modrinth.com/datapack/terralith", kind: "datapack" as const };
    assert.equal(await swap(shared, link), false);
    assert.match(raycast.asked.at(-1)!.message!, new RegExp(`shared.zip moves .*lose it too: .*${run} four`));
    assert.ok(existsSync(shared.path));
    raycast.answer = true;
    const other = join(world, "datapacks", "other.zip");
    writeFileSync(other, "mine");
    await withCli(`if [[ "$*" == *"package add"* ]]; then echo new > '${other}'; exit; fi`, () =>
      assert.rejects(swap(shared, link), /other\.zip is already in/),
    );
    assert.deepEqual([readFileSync(other, "utf8"), readFileSync(shared.path).length], ["mine", 0]);
    for (const id of ["sigma", "upsilon"]) {
      const download = await mod(id, "1.0.0");
      await install(job(download, three), []);
      await install(job(download, four), []);
    }
    const both = [...(await named("sigma", three)), ...(await named("upsilon", three))];
    const before = raycast.asked.length;
    await withCli(
      `if [[ "$*" == *"package rm"* && "$*" != *--yes* ]]; then echo 'error: shared. Run again with --yes' >&2; exit 1; fi`,
      () => remove(both, "both"),
    );
    assert.match(raycast.asked[before + 1].message!, new RegExp(`sigma.*${run} four\\n.*upsilon.*${run} four`));
    assert.deepEqual(await named("sigma", three), []);
    const into = { kind: "datapack" as const, world: `${run} world` };
    await assert.rejects(install(job(pack, three, into), []), /shared\.zip was added to .* in the meantime/);
    assert.equal(readFileSync(shared.path).length, 0);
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

  await t.test("replacing leaves every turned off build alone", async () => {
    await install(job(await mod(["pi", "rho"], "0.1.0"), two), await getContent([two]));
    const pair = (await named("pi", two))[0];
    await turnOff(pair, [pair.hash!]);
    for (const version of ["1.0.0", "2.0.0", "3.0.0"])
      await install(job(await mod("pi", version), two), await getContent([two]));
    const builds = (await named("pi", two)).map((c) => `${c.version} ${c.enabled ? "on" : "off"}`);
    assert.deepEqual(builds.sort(), ["0.1.0 off", "1.0.0 off", "2.0.0 off", "3.0.0 on"]);
    await install(job(await mod("pi", "2.0.0"), two), await getContent([two]));
    assert.deepEqual((await named("pi", two)).map((c) => c.version).sort(), ["0.1.0", "1.0.0", "2.0.0", "3.0.0"]);
    assert.deepEqual(await versionsOn("pi", two), ["2.0.0"]);
  });

  await t.test("stopping asks first, then ends only that game", async () => {
    const games = [one, two].map((instance) => {
      const child = spawn("sleep", ["300"]);
      const started = execFileSync("ps", ["-o", "lstart=", "-p", String(child.pid)], { env: { LC_ALL: "C" } });
      const time = Date.parse(started.toString().trim()) / 1000;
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
      raycast.preferences.skipConfirm = true;
      await stop((await getRunning())[0]);
      assert.equal(raycast.asked.length, asked);
      assert.deepEqual(await getRunning(), []);
    } finally {
      games.forEach((g) => g.kill());
    }
  });

  await t.test("a launch says what it does, and can be canceled at any point", async () => {
    const calls = join(process.env.HOME!, `${run} calls`);
    const pid = join(process.env.HOME!, `${run} pid`);
    const fake = join(process.env.HOME!, `${run} cli`);
    const usual = join(process.env.HOME!, `${run} default`);
    const broken = join(process.env.HOME!, `${run} broken`);
    const meanwhile = join(process.env.HOME!, `${run} meanwhile`);
    const stuck = join(process.env.HOME!, `${run} stuck`);
    const ending = join(process.env.HOME!, `${run} ending`);
    const slow = join(process.env.HOME!, `${run} slow`);
    const [steve, alex] = [1, 2].map((n) => `00000000-0000-0000-0000-00000000000${n}`);
    writeFileSync(usual, steve);
    writeFileSync(
      fake,
      `#!/bin/bash
echo "$*" >> "${calls}"
case "$*" in
  "account list")
    if [ -e "${slow}" ]; then sleep 3; fi
    printf 'Steve  offline  ${steve}\\nAlex  offline  ${alex}\\n' | sed "/$(cat "${usual}")/s/  offline/ (default)  offline/" ;;
  "account use ${steve}") [ ! -e "${stuck}" ] && printf %s "$3" > "${usual}" ;;
  "account use "*) printf %s "$3" > "${usual}" ;;
  ps) [ ! -e "${broken}" ] ;;
  *outdated*)
    sleep 1
    if [ -e "${meanwhile}" ]; then "$0" cluster "$2" launch; fi ;;
  *launch*)
    sleep 1
    if [ "$(cat "${ending}" 2>/dev/null)" = throws ]; then echo "error: no Java" >&2; exit 1; fi
    echo "played $2 as $(cat "${usual}")" >> "${calls}"
    if [ "$(cat "${ending}" 2>/dev/null)" = closes ]; then exit 0; fi
    sleep 60 >/dev/null 2>&1 &
    echo $! > "${pid} $2"
    started=$(date -j -f "%a %b %d %T %Y" "$(LC_ALL=C ps -o lstart= -p $! | xargs)" +%s)
    sqlite3 "${databasePath()}" "INSERT INTO game_sessions (cluster_id, started_at, ram_allocated_mb, pid, pid_started_at) VALUES ($2, '$(date -u +%FT%T).$RANDOM+00:00', 1, $!, $started)" ;;
  *stop*) kill $(cat "${pid} $2") ;;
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

      const [outdated] = (await getContent([one])).filter((c) => c.hash && c.enabled);
      const update = `INSERT INTO browser_package_updates (cluster_id, hash, provider, project_id, installed_version_id, latest_version_id, latest_version_name, checked_at) VALUES (${one.id}, '${outdated.hash}', 0, 'p', 'a', 'b', '9', '')`;
      execFileSync("sqlite3", [databasePath(), update]);
      assert.deepEqual(await start("Checking for updates"), ["Checking for updates", "Canceling"]);
      await new Promise((done) => setTimeout(done, 1500));
      assert.doesNotMatch(called(), /launch|package update/);
      execFileSync("sqlite3", [databasePath(), "DELETE FROM browser_package_updates"]);
      assert.match(raycast.toasts.at(-1)!.title, /Canceled launching/);

      assert.equal((await start("Opening Minecraft")).at(-1), "Canceling");
      assert.match(called(), /launch --detach[\s\S]*stop/);
      assert.deepEqual(await getRunning(), []);

      assert.deepEqual(
        (await start()).filter((s) => !/OneClient|as soon/.test(s)),
        ["Checking for updates", "Starting", "Opening Minecraft"],
      );
      const [game] = await getRunning();
      assert.equal(game.id, one.id);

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
      assert.match(called(), /account \S+2$|account use \S+2\n.*launch --detach\n/m);
      await kill(next);

      writeFileSync(meanwhile, "");
      writeFileSync(calls, "");
      await launch(one, { update: true });
      rmSync(meanwhile);
      assert.equal(called().match(/^played/gm)!.length, 1);
      assert.match(raycast.toasts.at(-1)!.title, /already running/);
      for (const running of await getRunning()) await kill(running);

      writeFileSync(broken, "");
      await cancelLaunch(one);
      assert.match(raycast.toasts.at(-1)!.title, /Could not stop/);
      rmSync(broken);

      const app = join(process.env.HOME!, "oneclient_app");
      symlinkSync(process.execPath, app);
      const open = spawn(app, ["-e", "setTimeout(() => {}, 60000)"]);
      try {
        const lock = join(environment.supportPath, "launching");
        mkdirSync(lock);
        utimesSync(lock, 0, 0);
        writeFileSync(usual, alex);
        stored.set("swapped-account", `${steve} ${alex}`);
        writeFileSync(calls, "");
        const player = { id: alex, name: "Alex", isDefault: false };
        await Promise.all([launch(one, { account: player, update: false }), launch(two, { update: false })]);
        const played = called().match(/^played .*$/gm)!;
        assert.deepEqual(played.sort(), [`played ${one.id} as ${alex}`, `played ${two.id} as ${steve}`].sort());
        assert.deepEqual(
          [readFileSync(usual, "utf8"), stored.has("swapped-account"), existsSync(lock)],
          [steve, false, false],
        );
        for (const running of await getRunning()) await kill(running);

        writeFileSync(calls, "");
        const pause = () => new Promise((done) => setTimeout(done, 200));
        const again = (signal?: AbortSignal) => launch(one, { account: player, update: false, signal });
        const shown = raycast.toasts.length;
        const queuedCancel = new AbortController();
        const first = again();
        await pause();
        const queued = again(queuedCancel.signal);
        await pause();
        const twice = again();
        queuedCancel.abort();
        await Promise.all([first, queued, twice]);
        assert.equal(called().match(/^played/gm)!.length, 1);
        assert.doesNotMatch(called(), /stop/);
        const titles = raycast.toasts.slice(shown).map((toast) => toast.title);
        assert.equal(titles.filter((title) => /Canceled launching/.test(title)).length, 1);
        assert.equal(titles.filter((title) => /already running/.test(title)).length, 1);
        for (const running of await getRunning()) await kill(running);

        writeFileSync(calls, "");
        const firstCancel = new AbortController();
        const dropped = again(firstCancel.signal);
        await pause();
        const kept = again();
        await pause();
        firstCancel.abort();
        await Promise.all([dropped, kept]);
        assert.equal(called().match(/^played/gm)!.length, 2);
        assert.equal(called().match(/stop/g)!.length, 1);
        assert.equal((await getRunning()).length, 1);
        for (const running of await getRunning()) await kill(running);
        assert.deepEqual(await getRunning(), []);

        writeFileSync(stuck, "");
        for (const [how, title] of [
          ["runs", /is running, but your usual account could not be set back/],
          ["closes", /closed while loading/],
          ["throws", /Could not launch/],
          ["canceled", /Canceled launching/],
          ["left over", /Could not launch/],
        ] as const) {
          writeFileSync(ending, how);
          if (how !== "left over") {
            writeFileSync(usual, steve);
            stored.delete("swapped-account");
          }
          const controller = new AbortController();
          if (how === "canceled") setTimeout(() => controller.abort(), 500);
          const before = raycast.toasts.length;
          await again(controller.signal);
          const text = raycast.toasts.slice(before).map((toast) => `${toast.title} ${toast.message ?? ""}`);
          assert.match(text.join("\n"), title);
          assert.match(text.join("\n"), /your usual account could not be set back/, how);
          for (const running of await getRunning()) await kill(running);
        }
        rmSync(stuck);
        rmSync(ending);
        await again();
        for (const running of await getRunning()) await kill(running);

        writeFileSync(slow, "");
        writeFileSync(calls, "");
        const early = new AbortController();
        setTimeout(() => early.abort(), 500);
        const asked = Date.now();
        await again(early.signal);
        assert.ok(Date.now() - asked < 2500);
        assert.match(raycast.toasts.at(-1)!.title, /Canceled launching/);
        assert.doesNotMatch(called(), /launch|account use/);
        rmSync(slow);
        await again();
        assert.doesNotMatch(raycast.toasts.at(-1)!.title, /could not be set back/);
        assert.deepEqual([readFileSync(usual, "utf8"), stored.has("swapped-account")], [steve, false]);
        for (const running of await getRunning()) await kill(running);
      } finally {
        open.kill();
      }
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
    await addPackage(two, "mr:zoomify");
    const on = (await named("zoomify", two)).filter((c) => c.enabled);
    assert.equal(on.length, 1);
    assert.notEqual(on[0].hash, local.hash);
  });

  await t.test("a link to an older version turns that version on", async () => {
    for (const [slug, kind, loader] of [
      ["modmenu", "mod", "fabric"],
      ["fresh-animations", "resourcepack", "minecraft"],
    ]) {
      const url = `https://api.modrinth.com/v2/project/${slug}/version?loaders=["${loader}"]&game_versions=["1.21.5"]`;
      const versions = (await (await fetch(url)).json()) as {
        id: string;
        project_id: string;
        files: { url: string }[];
      }[];
      const [newest, older] = versions;
      const on = async () =>
        (await getContent([one])).filter((c) => c.enabled && c.project === newest.project_id).map((c) => c.file);
      const file = ({ files }: typeof newest) => decodeURIComponent(files[0].url.split("/").pop()!);
      const link = `https://modrinth.com/${kind}/${slug}/version/${older.id}`;
      await addPackage(one, `mr:${slug}`);
      assert.deepEqual(await on(), [file(newest)]);
      await addPackage(one, link);
      assert.deepEqual(await on(), [file(older)]);
      await assert.rejects(addPackage(one, link), /already in/);
    }
  });

  await t.test("a pasted project takes the place of what it replaces", async () => {
    await install(job(await mod("gamma", "1.0.0"), two), await getContent([two]));
    const [gamma] = await named("gamma", two);
    const page = (path: string) => {
      const link = parseLink(`https://modrinth.com/${path}`);
      assert.ok(link?.type === "page");
      return link;
    };
    const untouched = (await getContent([two])).length;
    await assert.rejects(swap(gamma, page("resourcepack/fresh-animations")), /resource pack, not a mod/);
    assert.deepEqual([await versionsOn("gamma", two), (await getContent([two])).length], [["1.0.0"], untouched]);
    await swap(gamma, page("mod/modmenu"));
    assert.deepEqual([await versionsOn("gamma", two), (await versionsOn("modmenu", two)).length], [[], 1]);
    const [modmenu] = (await named("modmenu", two)).filter((c) => c.enabled);
    await assert.rejects(swap(modmenu, page("mod/modmenu")), /already installed/);
    assert.equal((await versionsOn("modmenu", two)).length, 1);
    await swap(modmenu, page("datapack/terralith"));
    assert.deepEqual(await versionsOn("modmenu", two), []);
    assert.equal((await getContent([two])).find((c) => c.enabled && /terralith/i.test(c.file))?.kind, "mod");

    const packs = async () => (await getContent([one])).filter((c) => c.kind === "datapack");
    const [old] = await packs();
    await swap(old, page("datapack/terralith"));
    const now = await packs();
    assert.equal(now.length, 1);
    assert.match(now[0].file, /terralith/i);
    await assert.rejects(swap(now[0], page("mod/terralith")), /already installed/);
    assert.deepEqual(
      (await packs()).map((c) => c.path),
      [now[0].path],
    );
    const { size } = statSync(now[0].path);
    writeFileSync(now[0].path, "older");
    await swap(now[0], page("datapack/terralith"));
    assert.deepEqual([(await packs()).length, statSync(now[0].path).size], [1, size]);
  });

  await t.test("a link to one version of a modpack opens that version", async () => {
    const link = parseLink("https://modrinth.com/modpack/fabulously-optimized/version/o14ppx2f");
    assert.ok(link?.type === "page");
    assert.equal((await fetchPack(link.name, link.version)).version.id, "o14ppx2f");
  });

  await t.test("adds what fits from a modpack, and says what does not", async () => {
    const { pack, version } = await fetchPack("fabulously-optimized");
    assert.equal(version.version_type, "release");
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
    assert.ok(!paths.some((p) => /bisect|log follow|^setup|(package|world|datapack) rm$/.test(p)));
  });

  await t.test("logs of an instance that never ran", async () => {
    assert.deepEqual(await getLogs([two]), []);
  });
});

export type { Content };
