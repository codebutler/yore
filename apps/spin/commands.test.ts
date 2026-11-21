import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, expect, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildSpinView } from "./view.ts";

const environments: Array<ReturnType<typeof recordingEnvironment>> = [];
afterAll(() => {
  for (const host of environments) host.environment.dispose();
});
function recordingWindow(): Window {
  const root = new Window({ frame: { name: "spin-commands", noTitlebar: true, noResize: true } });
  const host = recordingEnvironment();
  environments.push(host);
  host.environment.mount(root);
  windowSystem(root).reveal(false);
  return root;
}

test("Spin declares its commands, an empty title list and the old toolbar as default", async () => {
  const win = recordingWindow();
  const view = buildSpinView(win);
  const spec: Array<[string, string, string | null, string]> = [
    ["spin.new-page", "New Page", "plus", "New page"],
    ["spin.new-folder", "New Folder", "folder", "New folder"],
    // No icon: Publish renders as a text button.
    ["spin.publish", "Publish", null, "Publish to the live site"],
    ["spin.open-in-surf", "Open in Surf", "external-link", "Open in Surf"],
  ];
  for (const [id, label, icon, tooltip] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Spin declares its commands, an empty title list and the old toolbar as default requires win.command(id)",
    );
    expect([id, command.getLabel(), command.getIcon(), command.getTooltip()]).toEqual([
      id,
      label,
      icon,
      tooltip,
    ]);
    expect([id, command.getShortcuts()]).toEqual([id, []]);
  }
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "spin.new-page",
    "spin.new-folder",
    "flexible-space",
    "spin.publish",
    "spin.open-in-surf",
  ]);
  expect(win.toolbarItems()).toEqual([]);
  // Publish is available until a publish is running.
  expect(
    requiredFixtureValue(
      win.command("spin.publish"),
      'Spin declares its commands, an empty title list and the old toolbar as default requires win.command("spin.publish")',
    ).isEnabled(),
  ).toBe(true);
  await view.handle.onQuit();
  view.dispose();
});
