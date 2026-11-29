import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { buildBeaconView } from "./view.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
import type { AppRuntime } from "../../sdk/system/apps/internal/app-runtime.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

let release = () => {};
const warn = console.warn;

// The view puts a tray icon in on build; the tray asks the app runtime to
// register it, so a bare one is bound for the test.
beforeAll(() => {
  // Starting the feed network finds no service storage here and says so.
  console.warn = (...args: unknown[]) => {
    if (!String(args[0]).startsWith("[beacon]")) warn(...args);
  };
  release = bindAppRuntime({
    APPS: {},
    captureProcessScope: () => null,
    registerTrayIcon() {},
    unregisterTrayIcon() {},
  } as unknown as AppRuntime);
});
afterAll(() => {
  release();
  console.warn = warn;
});

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "beacon-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "beacon-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

test("Beacon declares its commands, a one-row title list and the old toolbar as default", () => {
  const win = recordingWindow();
  const view = buildBeaconView(win, { requestShow() {} });
  const spec: Array<[string, string, string, string]> = [
    ["beacon.refresh", "Refresh", "reload", "Feed"],
    ["beacon.compose", "New Post", "edit", "Feed"],
    ["beacon.follow", "Follow…", "plus", "Feed"],
    ["beacon.mark-all-read", "Mark All Read", "check", "Feed"],
    ["beacon.share-feed", "Copy Feed Link", "link", "Share"],
  ];
  for (const [id, label, icon, group] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Beacon declares its commands, a one-row title list and the old toolbar as default requires win.command(id)",
    );
    expect([command.getLabel(), command.getIcon(), command.getGroup()]).toEqual([
      label,
      icon,
      group,
    ]);
  }
  expect(win.getTitleCommands()).toEqual(["beacon.share-feed"]);
  expect(win.toolbarEntries()).toEqual([
    "beacon.refresh",
    "beacon.compose",
    "beacon.follow",
    "separator",
    "beacon.mark-all-read",
    "beacon.share-feed",
    "flexible-space",
    "beacon.search",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["beacon.search"]);
  view.dispose();
});
