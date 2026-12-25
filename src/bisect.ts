import { cluster } from "./cli";

export interface Search {
  title: string;
  body: string;
  mods: { name: string; role: string }[];
  /** The answers OneClient accepts now, such as "works" or "stop --disable-found". */
  answers: string[];
}

/** Reads what `bisect` prints. Without a list of mods, no search is running. */
export function parseSearch(output: string): Search | undefined {
  const lines = output.trimEnd().split("\n");
  const table = lines.findIndex((line) => /^MOD\s+ROLE\s*$/.test(line));
  if (table < 0) return undefined;
  const rest = lines.slice(table + 1);
  const end = rest.findIndex((line) => !/\S\s{2,}\S/.test(line));
  const rows = end < 0 ? rest : rest.slice(0, end);
  const next = end < 0 ? "" : rest.slice(end).join(" ");
  return {
    title: lines[0],
    body: lines.slice(1, table).join("\n\n"),
    mods: rows.map((row) => {
      const [name, role] = row.trim().split(/\s{2,}/);
      return { name, role };
    }),
    answers: [...next.matchAll(/ bisect ([a-z-]+(?: (?:--[a-z-]+|<\w+>))?)/g)].map((m) => m[1]),
  };
}

/** The instance a search is running for. OneClient runs one at a time. */
export async function findSearch<T extends { id: number }>(instances: T[]) {
  const found = await Promise.all(instances.map((i) => bisect(i, "status").catch(() => undefined)));
  return instances.find((_, i) => found[i]);
}

export async function bisect(instance: { id: number }, answer: string) {
  return parseSearch(await cluster(instance, "bisect", ...answer.split(" ")));
}
