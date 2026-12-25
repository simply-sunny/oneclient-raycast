import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { oneclient } from "./cli";
import { Instance } from "./instances";
import { LOADERS } from "./jar";
import { getContent } from "./packages";
import { gameDir } from "./paths";

interface Crash {
  path: string;
  date: Date;
}

/** The instance's newest crash report. Instances can share a game folder, so the version has to match. */
export async function getCrash({ folder_name, kind, mc_version }: Instance): Promise<Crash | undefined> {
  const folder = join(gameDir(folder_name, kind), "crash-reports");
  const names = (await readdir(folder).catch(() => [])).filter((name) => /^crash-.*\.txt$/.test(name));
  const crashes = await Promise.all(
    names.map(async (name) => ({ path: join(folder, name), date: (await stat(join(folder, name))).mtime })),
  );
  for (const crash of crashes.sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, 10)) {
    if ((await readFile(crash.path, "utf8")).includes(`Minecraft Version: ${mc_version}\n`)) return crash;
  }
}

/** The part of a crash report that says what went wrong, before the long list of details. */
export function crashSummary(text: string) {
  return text
    .split(/\n(?=A detailed walkthrough|-- )/)[0]
    .split("\n")
    .slice(0, 60)
    .join("\n")
    .trim();
}

export async function bugReport(instance: Instance) {
  const crash = await getCrash(instance);
  const [info, installed, crashText] = await Promise.all([
    oneclient("info"),
    getContent([instance]),
    crash && readFile(crash.path, "utf8"),
  ]);
  const computer = info.replace(/^.* folder .*\n?/gm, "").trim();
  const on = installed.filter((c) => c.enabled && !c.world);
  const off = installed.filter((c) => !c.enabled);
  return [
    `**${instance.name}** (Minecraft ${instance.mc_version}, ${LOADERS[instance.mc_loader] ?? "unknown loader"})`,
    computer.replaceAll("\n", " · "),
    ...(crash && crashText
      ? ["", `**Latest crash** (${crash.date.toLocaleString()})`, "```", crashSummary(crashText), "```"]
      : []),
    "",
    `**Mods and packs on** (${on.length})`,
    ...on.map((c) => `- ${[c.name, c.version].filter(Boolean).join(" ")}`),
    ...(off.length ? ["", `**Off:** ${off.map((c) => c.name).join(", ")}`] : []),
  ].join("\n");
}

/** Why the game closed, from its log. Fabric names the mods that do not fit together. */
export function closeReason(log: string) {
  const lines = log.split("\n");
  const details = lines.findIndex((line) => line.startsWith("More details:"));
  if (details >= 0) return lines[details + 1]?.replace(/^\s*-\s*/, "").trim();
  return lines
    .findLast((line) => /\/(ERROR|FATAL)\]: /.test(line))
    ?.replace(/^.*?\/(ERROR|FATAL)\]: /, "")
    .trim();
}
