import { Action, ActionPanel, Detail, Icon } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { readFile, stat } from "node:fs/promises";
import { copyRedacted } from "./copy";
import { FindBrokenMod } from "./find-broken-mod";
import { Instance } from "./instances";
import { readLog } from "./logs";
import { safeMarkdown } from "./markdown";
import { getContent, getLastInstall, LastInstall, undoInstall } from "./packages";
import { latestLog } from "./paths";
import { bugReport, closeReason, crashSummary, getCrash } from "./report";
import { getSessions } from "./stats";
import { withToast } from "./toast";

const TEN_MINUTES = 600_000;

async function getData(instance: Instance) {
  const log = latestLog(instance);
  const [text, written, crash, content, sessions] = await Promise.all([
    readLog(log).catch(() => ""),
    stat(log).catch(() => undefined),
    getCrash(instance),
    getContent([instance]),
    getSessions(instance),
  ]);
  const last = await getLastInstall(instance, content);
  return {
    log: written && log,
    reason: closeReason(text),
    // An older report is about another crash.
    report:
      crash && written && crash.date.getTime() > written.mtimeMs - 60_000
        ? crashSummary(await readFile(crash.path, "utf8"))
        : undefined,
    last,
    /** Whether the game ran fine with it, so something else is more likely. */
    played: sessions.some(
      ({ started_at, ended_at }) =>
        last &&
        Date.parse(started_at) > last.date.getTime() &&
        Date.parse(ended_at ?? "") - Date.parse(started_at) > TEN_MINUTES,
    ),
  };
}

function describe({ name, date, off }: LastInstall) {
  const back = off.map((c) => [c.name, c.version].filter(Boolean).join(" ")).join(", ");
  return safeMarkdown(`${name}, ${date.toLocaleString()}${back ? `. It replaced ${back}` : ""}`);
}

/** Why the game closed, and the ways to get it to start again. */
export function FixCrash({ instance }: { instance: Instance }) {
  const { data, error, isLoading, revalidate } = usePromise(getData, [instance], { onError: () => {} });
  const last = data?.last;
  const undo = last && (
    <Action
      title={`Undo Installing ${last.name}`}
      icon={Icon.Undo}
      onAction={async () => {
        const done = `Undid installing ${last.name}`;
        await withToast(`Undoing ${last.name}`, done, "Could not undo the install", () => undoInstall(instance, last));
        revalidate();
      }}
    />
  );
  return (
    <Detail
      navigationTitle={instance.name}
      isLoading={isLoading}
      markdown={
        error
          ? `# Could Not Read the Crash\n\n${safeMarkdown(error.message)}`
          : data &&
            [
              "# What Went Wrong",
              data.reason ? safeMarkdown(data.reason) : data.report ? "" : "The log has no errors.",
              ...(data.report ? [`\`\`\`\n${data.report}\n\`\`\``] : []),
              ...(last ? ["## Last Installed", describe(last)] : []),
            ].join("\n\n")
      }
      actions={
        data && (
          <ActionPanel>
            {!data.played && undo}
            <Action.Push title="Find Broken Mod" icon={Icon.Bug} target={<FindBrokenMod instance={instance} />} />
            {data.played && undo}
            {data.log && <Action.Open title="Open Log" icon={Icon.Document} target={data.log} />}
            <Action
              title="Copy Bug Report"
              icon={Icon.Clipboard}
              onAction={() => copyRedacted("bug report", () => bugReport(instance))}
            />
          </ActionPanel>
        )
      }
    />
  );
}
