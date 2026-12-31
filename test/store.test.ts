import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { DETAILS, shortcut } from "../src/shortcuts";

interface Named {
  name: string;
  title?: string;
  default?: unknown;
  preferences?: Named[];
}
interface Manifest {
  description: string;
  commands: Named[];
  preferences?: Named[];
}

const PUBLISHED = "https://raw.githubusercontent.com/raycast/extensions/main/extensions/oneclient/package.json";
const NEEDS: [RegExp, string][] = [
  [/^(Action|Action\.(Push|SubmitForm)|ActionPanel\.Submenu)$/, "icon"],
  [/^(List|Grid)$/, "searchBarPlaceholder"],
  [/^Form\.Text(Field|Area)$/, "placeholder"],
];
const COMMON: Record<string, [mac: string, windows: string]> = {
  Copy: ["cmd+shift+c", "ctrl+shift+c"],
  Open: ["cmd+o", "ctrl+o"],
  Refresh: ["cmd+r", "ctrl+r"],
  Remove: ["ctrl+x", "ctrl+d"],
  RemoveAll: ["ctrl+shift+x", "ctrl+alt+d"],
  ToggleQuickLook: ["cmd+y", "ctrl+y"],
};
const manifest: Manifest = JSON.parse(readFileSync("package.json", "utf8"));
const preferences = ({ preferences = [], commands }: Manifest) => [
  ...preferences,
  ...commands.flatMap((command) =>
    (command.preferences ?? []).map((own) => ({ ...own, name: `${command.name}.${own.name}` })),
  ),
];

function find(look: (node: ts.Node, source: ts.SourceFile) => string | false | undefined) {
  return readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name))
    .flatMap((name) => {
      const source = ts.createSourceFile(name, readFileSync(`src/${name}`, "utf8"), ts.ScriptTarget.Latest, true);
      const found: string[] = [];
      const visit = (node: ts.Node) => {
        const problem = look(node, source);
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        if (problem) found.push(`src/${name}:${line + 1} ${problem}`);
        ts.forEachChild(node, visit);
      };
      visit(source);
      return found;
    });
}

test("the store description is one sentence of 50 to 155 characters", () => {
  assert.match(manifest.description, /^(?=.{50,155}$)[A-Z][^.]*(\.\S[^.]*)*\.$/);
});

test("every action has an icon and every search bar and text field a placeholder", () => {
  const missing = find((node, source) => {
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
    const tag = node.tagName.getText(source);
    const needed = NEEDS.find(([tags]) => tags.test(tag))?.[1];
    const names = node.attributes.properties.map((own) => own.name?.getText(source));
    return needed && !names.includes(needed) && !names.includes(undefined) && `<${tag}> has no ${needed}`;
  });
  assert.deepEqual(missing, []);
});

test("no shortcut takes the keys of a Raycast shortcut on the same screen, on a Mac or on Windows", () => {
  type Both = Record<"macOS" | "Windows", { modifiers: string[]; key: string }>;
  const clashes = readdirSync("src").flatMap((name) => {
    const text = readFileSync(`src/${name}`, "utf8");
    const common = [...text.matchAll(/Shortcut\.Common\.(\w+)/g)].flatMap(([, used]) => {
      assert.ok(COMMON[used], `add the keys of ${used} to COMMON`);
      return COMMON[used];
    });
    return [...text.matchAll(/shortcut=\{(?:DETAILS|shortcut\("(\w+)"(, "shift")?\))\}/g)].flatMap(
      ([own, key, shift]) => {
        const both = (key ? shortcut(key as "a", shift ? "shift" : undefined) : DETAILS) as Both;
        return [both.macOS, both.Windows]
          .map((keys) => [...keys.modifiers, keys.key].join("+"))
          .filter((keys) => common.includes(keys))
          .map((keys) => `src/${name} ${own} is ${keys}`);
      },
    );
  });
  assert.deepEqual(clashes, []);
});

test("the text uses US spelling", () => {
  const british = find(
    (node) =>
      (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node)) &&
      /\b(cancell(ed|ing)|colou?rs?(?<=our|ours)|organis|recognis|favourite)/i.exec(node.text)?.[0],
  );
  assert.deepEqual(british, []);
});

test("streams are joined with pipeline, which handles the errors of both", () => {
  const piped = find((node) => ts.isPropertyAccessExpression(node) && node.name.text === "pipe" && ".pipe(");
  assert.deepEqual(piped, []);
});

test("an update keeps saved settings and command names, and the changelog has each new title", async (t) => {
  const response = await fetch(PUBLISHED).catch(() => undefined);
  if (!response?.ok) return t.skip("the published version could not be read");
  const published = (await response.json()) as Manifest;
  const now = new Map(preferences(manifest).map((own) => [own.name, own.default]));
  const lost = preferences(published).filter((old) => !now.has(old.name) || now.get(old.name) !== old.default);
  assert.deepEqual(lost, []);
  const entry = existsSync("CHANGELOG.md") && readFileSync("CHANGELOG.md", "utf8").split(/^## /m)[1];
  for (const { name, title } of published.commands) {
    const command = manifest.commands.find((own) => own.name === name);
    assert.ok(command, `${name} is gone`);
    assert.ok(
      command.title === title || entry === false || entry.includes(title!),
      `the changelog leaves out the rename of ${title}`,
    );
  }
});
