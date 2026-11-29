import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { signal } from "../../sdk/std/signal.ts";
import { buildExecutorHubView, type HubApp } from "./hub-view.ts";
import { DEFAULT_PREFS } from "./settings.ts";

function recordingWindow(): Window {
  const root = new Window({
    frame: { name: "executor-commands", noTitlebar: true, noResize: true },
  });
  const mounted = root.mount(new RecordingRenderer(), "executor-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

const INSTALLED: HubApp = {
  key: "/Home/Library/Mac/Paint",
  name: "Paint",
  icon: "px-folder",
  startupApp: "/Home/Library/Mac/Paint",
  source: "My Mac",
  installed: true,
};
const AVAILABLE: HubApp = {
  ...INSTALLED,
  key: "bundled:Wallops",
  name: "Wallops",
  installed: false,
};

function build(apps: HubApp[], calls: string[]) {
  const list = signal(apps);
  const win = recordingWindow();
  buildExecutorHubView(win, {
    apps: list,
    onLaunch: (a) => calls.push(`launch:${a.name}`),
    onGet: (a) => calls.push(`get:${a.name}`),
    compatEntries: [],
    decorations: "frameless",
    prefs: DEFAULT_PREFS,
    onPrefs: () => {},
    onSwitchMode: (mode) => fixturePromise(() => mode),
  });
  return { win, list };
}

test("the hub declares executor.open-selected, an empty title list and it as the default toolbar", () => {
  const { win } = build([INSTALLED], []);
  expect(win.command("executor.open-selected")).toBeTruthy();
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual(["executor.open-selected"]);
  expect(win.toolbarItems()).toEqual([]);
});

test("Open follows the selected row: Open for an installed app, Get for an available one", () => {
  const calls: string[] = [];
  const { win } = build([INSTALLED], calls);
  const command = requiredFixtureValue(
    win.command("executor.open-selected"),
    'Open follows the selected row: Open for an installed app, Get for an available one requires win.command("executor.open-selected")',
  );
  expect([command.getLabel(), command.getIcon(), command.isEnabled()]).toEqual([
    "Open Paint",
    "folder",
    true,
  ]);
  command.run();
  expect(calls).toEqual(["launch:Paint"]);

  const available = build([AVAILABLE], calls);
  const get = requiredFixtureValue(
    available.win.command("executor.open-selected"),
    'Open follows the selected row: Open for an installed app, Get for an available one requires available.win.command("executor.open-selected")',
  );
  expect([get.getLabel(), get.getIcon()]).toEqual(["Get Wallops", "download"]);
  get.run();
  expect(calls).toEqual(["launch:Paint", "get:Wallops"]);
});

test("with no applications there is no selection and the command is disabled", () => {
  const { win } = build([], []);
  const command = requiredFixtureValue(
    win.command("executor.open-selected"),
    'with no applications there is no selection and the command is disabled requires win.command("executor.open-selected")',
  );
  expect([command.getLabel(), command.isEnabled()]).toEqual(["Open", false]);
});
