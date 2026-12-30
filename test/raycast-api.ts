import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const raycast = {
  preferences: { skipConfirm: false, updateMods: false } as Record<string, unknown>,
  answer: true,
  asked: [] as { title: string; message?: string }[],
  copied: [] as unknown[],
  toasts: [] as { title: string; message?: string; style?: string; shown: number }[],
};

const names = new Proxy({}, { get: (_, key) => String(key) });
const any: unknown = new Proxy(() => {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => "" : any) });
export const [Action, ActionPanel, AI, Detail, Form, Grid, List, Keyboard, MenuBarExtra] = Array(9).fill(any);
export const OAuth = { RedirectMethod: names, PKCEClient: class {} };
export const [Icon, Color, LaunchType] = Array(3).fill(names);
export const Alert = { ActionStyle: names };
export const Toast = { Style: names };
export const environment = {
  supportPath: mkdtempSync(join(tmpdir(), "oneclient-")),
  assetsPath: "assets",
  isDevelopment: false,
};

export class Cache {
  private readonly known = new Map<string, string>();
  get = (key: string) => this.known.get(key);
  set = (key: string, value: string) => void this.known.set(key, value);
}

export const getPreferenceValues = () => raycast.preferences;
export const getApplications = async () => [{ bundleId: "org.polyfrost.OneClient" }];
export async function confirmAlert(question: { title: string; message?: string }) {
  raycast.asked.push(question);
  return raycast.answer;
}
export async function showToast(options: { title: string; message?: string }) {
  const toast = { ...options, shown: 0, hide: async () => {}, show: async () => void toast.shown++ };
  raycast.toasts.push(toast);
  return toast;
}
export const showHUD = async (title: string) => showToast({ title });
export const [open, openExtensionPreferences, launchCommand, useNavigation] = Array(4).fill(async () => {});
export const Clipboard = {
  copy: async (content: unknown) => void raycast.copied.push(content),
  readText: async () => undefined,
};
export const stored = new Map<string, string>();
export const LocalStorage = {
  getItem: async (key: string) => stored.get(key),
  setItem: async (key: string, value: string) => void stored.set(key, value),
  removeItem: async (key: string) => void stored.delete(key),
};
