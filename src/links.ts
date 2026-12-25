import { createWriteStream } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export type Link =
  /** Something on Modrinth or CurseForge, which OneClient downloads by itself. */
  | { type: "page"; url: string; name: string; modpack: boolean }
  | { type: "file"; url: string; name: string }
  | { type: "github"; url: string; name: string; repo: string; tag?: string };

/** What a GitHub release has to download. */
export interface RemoteFile {
  name: string;
  url: string;
  release: string;
  date: Date;
  size: number;
}

const CONTENT = /\.(jar|zip|mrpack)$/i;
function decode(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function parseLink(text = ""): Link | undefined {
  if (!URL.canParse(text.trim())) return undefined;
  const { protocol, hostname, pathname, href: url } = new URL(text.trim());
  if (protocol !== "https:") return undefined;
  const host = hostname.replace(/^www\./, "");
  const page =
    (host === "modrinth.com" && pathname.match(/^\/(mod|plugin|resourcepack|shader|datapack|modpack)\/([^/]+)/)) ||
    (host === "curseforge.com" &&
      pathname.match(/^\/minecraft\/(mc-mods|texture-packs|shaders|data-packs|modpacks)\/([^/]+)/));
  if (page) return { type: "page", url, name: page[2], modpack: page[1].startsWith("modpack") };
  if (CONTENT.test(pathname)) return { type: "file", url, name: basename(decode(pathname)) };
  const repo =
    host === "github.com" && pathname.match(/^\/([\w.-]+\/[\w.-]+?)(?:\/releases(?:\/latest|\/tag\/([^/]+))?)?\/?$/);
  if (!repo) return undefined;
  const tag = repo[2] && decode(repo[2]);
  return { type: "github", url, name: [repo[1], tag].filter(Boolean).join(" "), repo: repo[1], tag };
}

async function github<T>(path: string) {
  const response = await fetch(`https://api.github.com/repos/${path}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "raycast-extension" },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.ok) return response.json() as Promise<T>;
  if (response.status === 404) throw new Error("GitHub has nothing there, or it is private");
  if (response.headers.get("x-ratelimit-remaining") === "0") throw new Error("GitHub's hourly limit is used up");
  throw new Error(`GitHub answered with ${response.status}`);
}

interface Release {
  name: string | null;
  tag_name: string;
  assets: { name: string; browser_download_url: string; created_at: string; size: number }[];
}

/** Everything the repository's releases have to download, newest first. */
export async function getRemoteFiles({ repo, tag }: Extract<Link, { type: "github" }>): Promise<RemoteFile[]> {
  const releases = tag
    ? [await github<Release>(`${repo}/releases/tags/${encodeURIComponent(tag)}`)]
    : await github<Release[]>(`${repo}/releases?per_page=10`);
  return releases.flatMap(({ name, tag_name, assets }) =>
    assets
      .filter((a) => CONTENT.test(a.name))
      .map((a) => ({
        name: a.name,
        url: a.browser_download_url,
        release: name || tag_name,
        date: new Date(a.created_at),
        size: a.size,
      })),
  );
}

const safe = (name: string) => basename(name).replace(/[\\/:*?"<>|]/g, "-");

async function save(response: Response, path: string) {
  if (!response.ok || !response.body) throw new Error(`The site answered with ${response.status}`);
  // Expired links often answer with a web page instead of the file.
  if (response.headers.get("content-type")?.startsWith("text/html")) throw new Error("The link is not a file");
  await pipeline(Readable.fromWeb(response.body), createWriteStream(path));
  return path;
}

/** Downloads the file, and returns the path. */
export async function download({ url, name }: { url: string; name: string }) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) });
  // Its own folder every time, so files with the same name don't replace each other.
  return save(response, join(await mkdtemp(join(tmpdir(), "oneclient-")), safe(name)));
}
