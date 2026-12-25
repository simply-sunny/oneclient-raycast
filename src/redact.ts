import { hostname, userInfo } from "node:os";

export interface Account {
  name: string;
  id: string;
  isDefault: boolean;
}

/** What to leave in. Everything is hidden unless asked for. */
export interface Show {
  name?: boolean;
  computer?: boolean;
}

const HIDDEN = "[censored]";
// The patterns OneClient censors its own logs with, plus the player id from the launch arguments.
const SECRETS =
  /(--(?:accessToken|session(?:Id)?|uuid|xuid|clientId)['"]?[\s,=]+['"]?)[^\s,[\]'"]+|(\(Session ID is )[^)\s]+|(token:)[^:\s]+|(Setting user: [^,\s]+, )\S+|eyJ[\w-]+\.[\w-]+\.[\w-]*/g;
const USERNAME = /(--username['"]?[\s,=]+['"]?)[^\s,[\]'"]+/g;
// A name with spaces only counts up to the next slash.
const HOME_FOLDER = /([\\/](?:Users|home)[\\/]+)(?:[^\\/:"'<>|\r\n]{1,64}(?=[\\/])|[^\\/\s:"'<>|]+)/gi;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Removes session tokens and player ids, and the player's and computer's names unless they should show. */
export function redact(
  text: string,
  accounts: Pick<Account, "name" | "id">[],
  show: Show = {},
  computer = [userInfo().username, hostname()],
) {
  const names = [...accounts.map((a) => a.name), ...[...text.matchAll(/Setting user: ([^,\s]+)/g)].map((m) => m[1])];
  const personal = [
    ...accounts.flatMap(({ id }) => [id, id.replaceAll("-", "")]),
    ...(show.name ? [] : names.map(escape)),
    ...(show.computer ? [] : computer.map((name) => `(?<!\\w)${escape(name)}(?!\\w)`)),
  ].sort((a, b) => b.length - a.length);
  let safe = text.replace(SECRETS, (_, ...groups) => groups.slice(0, 4).join("") + HIDDEN);
  if (!show.name) safe = safe.replace(USERNAME, `$1${HIDDEN}`);
  if (!show.computer) safe = safe.replace(HOME_FOLDER, `$1${HIDDEN}`);
  // An empty pattern would match between all letters.
  return personal.length ? safe.replace(new RegExp(personal.join("|"), "gi"), HIDDEN) : safe;
}
