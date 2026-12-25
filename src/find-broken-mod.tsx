import { Action, ActionPanel, Detail, Icon } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useEffect } from "react";
import { bisect } from "./bisect";
import { Instance } from "./instances";
import { launch } from "./launch";
import { withToast } from "./toast";

const ANSWERS: Record<string, { title: string; icon: Icon }> = {
  broken: { title: "Still Broken", icon: Icon.XMarkCircle },
  works: { title: "Works Now", icon: Icon.CheckCircle },
  unsure: { title: "Something Else Went Wrong", icon: Icon.QuestionMarkCircle },
  "keep-on": { title: "Keep the Missing Mod On", icon: Icon.Plus },
  "keep-on --cleared": { title: "Keep Cleared Mods On", icon: Icon.Plus },
  "stop --disable-found": { title: "Turn Off the Broken Mod and Finish", icon: Icon.Checkmark },
  continue: { title: "Look for Another Problem", icon: Icon.MagnifyingGlass },
  skip: { title: "Ask After the Next Launch", icon: Icon.Clock },
  undo: { title: "Undo Last Answer", icon: Icon.Undo },
  restart: { title: "Start Over", icon: Icon.ArrowCounterClockwise },
};

const INTRO = `# Find the broken mod

1. OneClient turns off half your mods and you launch the game.
2. Close the game, then say here whether the problem is still there.
3. After a few launches, only the broken mod is left.

Your mods come back on when you finish or stop.`;

export function FindBrokenMod({ instance }: { instance: Instance }) {
  const { data, error, isLoading, revalidate } = usePromise(bisect, [instance, "status"], {
    onError: () => {},
  });
  // Closing the game is what makes OneClient ask for an answer.
  useEffect(() => {
    const timer = setInterval(revalidate, 3000);
    return () => clearInterval(timer);
  }, [revalidate]);

  const answer = async (command: string, doing = "Switching mods", done = "Ready for the next launch") => {
    await withToast(doing, done, "Could not continue the search", async () => {
      await bisect(instance, command);
    });
    revalidate();
  };
  const launchAction = <Action title="Launch" icon={Icon.Play} onAction={() => launch(instance, { update: false })} />;
  const answers = data?.answers.filter((a) => a in ANSWERS) ?? [];
  const table = data?.mods.map(({ name, role }) => `| ${name.replaceAll("|", "\\|")} | ${role} |`).join("\n");

  return (
    <Detail
      navigationTitle={instance.name}
      isLoading={isLoading && !data}
      markdown={
        error
          ? `# Could Not Read the Search\n\n${error.message}`
          : data
            ? `# ${data.title}\n\n${data.body}\n\n| Mod | |\n|---|---|\n${table}`
            : isLoading
              ? ""
              : INTRO
      }
      actions={
        <ActionPanel>
          {!data && !isLoading && !error && (
            <Action
              title="Start Search"
              icon={Icon.MagnifyingGlass}
              onAction={() => answer("start", "Reading your mods")}
            />
          )}
          {data && !answers.length && launchAction}
          {answers.map((command) => (
            <Action key={command} {...ANSWERS[command]} onAction={() => answer(command)} />
          ))}
          {data && (
            <ActionPanel.Section>
              {answers.length > 0 && launchAction}
              {!answers.includes("undo") && <Action {...ANSWERS.undo} onAction={() => answer("undo")} />}
              <Action
                title="Stop and Turn Mods Back on"
                icon={Icon.Stop}
                style={Action.Style.Destructive}
                onAction={() => answer("stop", "Turning mods back on", "Your mods are back on")}
              />
            </ActionPanel.Section>
          )}
        </ActionPanel>
      }
    />
  );
}
