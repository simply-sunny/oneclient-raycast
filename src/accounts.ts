import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { authPath } from "./paths";

interface Auth {
  users: Record<string, { username: string; signed_out?: boolean; kind?: string }>;
  default_user: string | null;
}

function readAuth(path: string): Auth {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // The parse error quotes the file, which holds login tokens, so it is not passed on.
    throw new Error("Could not read your OneClient accounts");
  }
}

export function getAccounts(path = authPath()) {
  const { users, default_user } = readAuth(path);
  const accounts = Object.entries(users).map(([id, a]) => ({
    id,
    username: a.username,
    note: a.kind === "offline" ? "offline" : a.signed_out ? "signed out" : undefined,
  }));
  return { accounts, current: default_user ?? undefined };
}

/** Makes this account OneClient's current one. */
export function switchAccount(id: string, path = authPath()) {
  const auth = readAuth(path);
  const account = auth.users[id];
  if (!account) throw new Error("That account is no longer in OneClient");
  if (account.signed_out && account.kind !== "offline")
    throw new Error(`Sign in to ${account.username} in OneClient first`);
  if (auth.default_user === id) return;

  // Written to a second file and renamed, so OneClient never reads half a file.
  const temp = `${path}.raycast.tmp`;
  writeFileSync(temp, JSON.stringify({ ...auth, default_user: id }, null, 2), { mode: 0o600 });
  renameSync(temp, path);
}
