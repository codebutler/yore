import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildSpinView } from "./view.ts";

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "spin-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "spin-commands");
  root.own(() => mounted.unmount());
  windowSystem(root).reveal(false);
  return root;
}

test("Spin declares its commands, an empty title list and the old toolbar as default", () => {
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
    const command = win.command(id)!;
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
  expect(win.command("spin.publish")!.isEnabled()).toBe(true);
  view.dispose();
});
