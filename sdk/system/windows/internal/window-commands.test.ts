import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Box, type Window } from "../../../gui/toolkit.ts";
import {
  recordingWindowEnvironment as recordingEnvironment,
  recordingWindowHost,
} from "../../../gui/test-environment.ts";
import { memoryWidgetState, type WindowHost } from "../../../gui/internal/host-services.ts";
import { signal } from "../../../std/signal.ts";
import {
  createSemanticWindowMounts,
  environmentDesktopWindowComposition,
} from "./semantic-window-mounts.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { Command } from "../../../gui/commands.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import {
  availableShortcuts,
  setShortcutPlatform,
  shortcutPlatform,
  shortcutsInBrowserTab,
} from "../../../gui/shortcuts.ts";
import {
  addWindowCommands,
  TILE_REGIONS,
  WINDOW_COMMAND_CHORDS,
  windowFrameMenu,
  windowSnapMenu,
  windowToolbarMenu,
  type WindowCommandActions,
} from "./window-commands.ts";
import type { DesktopInfo } from "../../desktops.ts";

/** `customizeToolbar`: the window host's Customize Toolbar sheet (none: the
 *  host has none). */
function fixture(
  transients = false,
  customizeToolbar?: WindowHost["customizeToolbar"],
  showAbout?: WindowHost["showAbout"],
) {
  const host =
    customizeToolbar || showAbout
      ? recordingEnvironment(320, 240, {
          host: {
            windows: {
              ...recordingWindowHost().host,
              ...(customizeToolbar ? { customizeToolbar } : {}),
              ...(showAbout ? { showAbout } : {}),
            },
            widgetState: memoryWidgetState(),
          },
        })
      : recordingEnvironment();
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: () => {},
  });
  const mounts = createSemanticWindowMounts(
    { ...environmentDesktopWindowComposition(host.environment), transients },
    system,
    () => {},
  );
  return {
    ...host,
    system,
    mounts,
    dispose() {
      mounts.dispose();
      system.dispose();
      host.environment.dispose();
    },
  };
}

function desktops(count: number): DesktopInfo[] {
  return Array.from({ length: count }, (_, index) => ({
    index,
    label: `Desktop ${String(index + 1)}`,
  }));
}

/** Window command actions that record what ran. */
function fakeActions(count = 1) {
  const calls: string[] = [];
  const region = signal<string | null>(null);
  const desk = signal(0);
  const actions: WindowCommandActions = {
    minimize: () => calls.push("minimize"),
    toggleMaximize: () => calls.push("maximize"),
    toggleCollapse: () => calls.push("collapse"),
    snap: (_win, where) => {
      calls.push(`snap:${where}`);
      region.set(where);
    },
    snapRegion: () => region.get(),
    close: () => calls.push("close"),
    desktops: () => desktops(count),
    windowDesktop: () => desk.get(),
    moveToDesktop: (_win, index) => {
      calls.push(`desktop:${String(index)}`);
      desk.set(index);
    },
  };
  return { actions, calls, region, desk };
}

const WINDOW_IDS = [
  "window.minimize",
  "window.maximize",
  "window.roll-up",
  "window.tile",
  "window.close",
  "window.command-palette",
];

/** The standard editing commands every app window also carries. */
const EDIT_IDS = [
  "edit.undo",
  "edit.redo",
  "edit.cut",
  "edit.copy",
  "edit.paste",
  "edit.select-all",
];

test("Window keys do not overlap browser-tab command alternates", () => {
  const beforePlatform = shortcutPlatform();
  const beforeBrowserTab = shortcutsInBrowserTab();
  const windowChords = Object.values(WINDOW_COMMAND_CHORDS);
  try {
    for (const platform of ["mac", "other"] as const) {
      setShortcutPlatform(platform, true);
      for (const chord of [
        "mod+n",
        "mod+t",
        "mod+w",
        "mod+shift+n",
        "mod+shift+t",
        "mod+shift+w",
      ]) {
        for (const alternate of availableShortcuts([chord]).filter((value) => value !== chord)) {
          const resolved = alternate.replace(/^mod\+/, platform === "mac" ? "meta+" : "ctrl+");
          expect(windowChords).not.toContain(resolved);
        }
      }
      // Close Window reserves the would-be non-Mac alternate of mod+shift+w.
      expect(availableShortcuts(["mod+shift+w"])).toEqual(["mod+shift+w"]);
    }
  } finally {
    setShortcutPlatform(beforePlatform, beforeBrowserTab);
  }
});

test("every mounted window has the Window commands", async () => {
  const host = fixture(true);
  try {
    const app = await host.mounts.mountWindow(
      { app: "probe", title: "App", body: new Box() },
      null,
    );
    expect(app.commands().map((command) => command.id)).toEqual([
      ...WINDOW_IDS,
      ...EDIT_IDS,
      "app.about",
    ]);
    const frame = app.commands().filter((command) => command.id.startsWith("window."));
    expect(frame.every((command) => command.getGroup() === "Window")).toBe(true);
    expect(frame.every((command) => command.isEnabled())).toBe(true);
    // Each has a key (Tile's are on its rows), shown on its palette row.
    expect(frame.map((command) => command.getShortcut())).toEqual([
      "ctrl+alt+arrowdown",
      "ctrl+alt+arrowup",
      "ctrl+alt+r",
      null,
      "ctrl+alt+shift+w",
      "mod+shift+p",
    ]);
    // Nothing has the focus to act on yet.
    const edit = app.commands().filter((command) => command.id.startsWith("edit."));
    expect(edit.every((command) => command.getGroup() === "Edit")).toBe(true);
    expect(edit.some((command) => command.isEnabled())).toBe(false);

    // Abilities: no collapse, no roll-up; no minimize button, a disabled Minimize.
    const plain = await host.mounts.mountWindow(
      { app: "probe", title: "Plain", noCollapse: true, noMinimize: true, noClose: true },
      null,
    );
    expect(plain.command("window.roll-up")).toBeNull();
    expect(plain.command("window.minimize")?.isEnabled()).toBe(false);
    expect(plain.command("window.close")?.isEnabled()).toBe(false);
    expect(plain.command("window.maximize")?.isEnabled()).toBe(true);

    // A dialog or a sheet is no app window: no Window commands. A program's
    // sheet is edited like its windows (the Edit commands); the Dialog
    // service's alert keeps its keys to itself.
    const alert = await host.mounts.mountWindow(
      { app: "probe", title: "Alert", dialog: "alert", modal: true },
      null,
    );
    const sheet = await host.mounts.mountWindow({ app: "probe", title: "Sheet", sheet: app }, null);
    expect(alert.commands()).toEqual([]);
    expect(sheet.commands().map((command) => command.id)).toEqual(EDIT_IDS);
  } finally {
    host.dispose();
  }
});

test("tile left snaps the window", async () => {
  const host = fixture();
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "App" }, null);
    for (const command of win.commands()) win.removeCommand(command.id);
    const { actions, calls } = fakeActions();
    const stop = addWindowCommands(win, actions);
    const tile = requireFixture(
      win.command("window.tile"),
      'window-commands.test.ts:202: expected win.command("window.tile")',
    );
    const children = tile.getChildren();
    expect(children.map((child) => child.id)).toEqual(
      TILE_REGIONS.map(({ region }) => `window.tile-${region}`),
    );
    expect(children.map((child) => child.getLabel())).toEqual([
      "Left",
      "Right",
      "Top",
      "Bottom",
      "Top Left",
      "Top Right",
      "Bottom Left",
      "Bottom Right",
    ]);
    expect(children[0].getIcon()).toBe("snap-left");
    // The halves have keys; the corners have none.
    expect(children.map((child) => child.getShortcut())).toEqual([
      "ctrl+alt+shift+arrowleft",
      "ctrl+alt+shift+arrowright",
      "ctrl+alt+shift+arrowup",
      "ctrl+alt+shift+arrowdown",
      null,
      null,
      null,
      null,
    ]);
    expect(children[0].run()).toBe(true);
    expect(calls).toEqual(["snap:left"]);
    // The current tile is marked.
    expect(children[0].isChecked()).toBe(true);
    expect(children[1].isChecked()).toBe(false);
    stop();
    expect(win.commands()).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("a window whose content has one size is never maximized or tiled", async () => {
  const host = fixture();
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "App" }, null);
    const able = () => [
      win.canMaximize(),
      win.command("window.maximize")?.isEnabled(),
      win.command("window.tile")?.isEnabled(),
      win.command("window.tile")?.getChildren()[0]?.isEnabled(),
    ];
    const limits = (minWidth: number, minHeight: number, maxWidth: number, maxHeight: number) =>
      win.appearance({ contentSizeLimits: { minWidth, minHeight, maxWidth, maxHeight } });
    // Limits arrive after the window, and may change.
    limits(200, 100, 0, 0);
    expect(able()).toEqual([true, true, true, true]);
    limits(200, 300, 200, 300);
    expect(able()).toEqual([false, false, false, false]);
    limits(200, 300, 200, 0);
    expect(able()).toEqual([true, true, true, true]);
  } finally {
    host.dispose();
  }
});

test("Maximize reads Restore while maximized", async () => {
  const host = fixture();
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "App" }, null);
    const maximize = requireFixture(
      win.command("window.maximize"),
      'window-commands.test.ts:245: expected win.command("window.maximize")',
    );
    const rollUp = requireFixture(
      win.command("window.roll-up"),
      'window-commands.test.ts:246: expected win.command("window.roll-up")',
    );
    expect(maximize.getLabel()).toBe("Maximize");
    windowSystem(win).applyFrameState({ maximized: true });
    expect(maximize.getLabel()).toBe("Restore");
    windowSystem(win).applyFrameState({ maximized: false });
    expect(maximize.getLabel()).toBe("Maximize");
    expect(rollUp.getLabel()).toBe("Roll Up");
    windowSystem(win).toggleCollapse();
    expect(rollUp.getLabel()).toBe("Unroll");
  } finally {
    host.dispose();
  }
});

test("the Maximize right-click menu is the tile submenu", async () => {
  const host = fixture();
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "App" }, null);
    const menu = requireFixture(
      windowSnapMenu(win),
      "window-commands.test.ts:264: expected windowSnapMenu(win)",
    );
    const rows = menu.items();
    expect(rows[0].getText()).toBe("Maximize");
    expect(rows[1].isSeparator()).toBe(true);
    expect(rows.slice(2).map((row) => row.getText())).toEqual(
      requireFixture(
        win.command("window.tile"),
        'window-commands.test.ts:269: expected win .command("window.tile")',
      )
        .getChildren()
        .map((child) => child.getLabel()),
    );
  } finally {
    host.dispose();
  }
});

test("move-to-desktop appears only with two desktops", async () => {
  const host = fixture();
  try {
    const one = await host.mounts.mountWindow({ app: "probe", title: "One" }, null);
    for (const command of one.commands()) one.removeCommand(command.id);
    addWindowCommands(one, fakeActions(1).actions);
    expect(one.command("window.move-to-desktop")).toBeNull();

    const two = await host.mounts.mountWindow({ app: "probe", title: "Two" }, null);
    for (const command of two.commands()) two.removeCommand(command.id);
    const { actions, calls } = fakeActions(2);
    addWindowCommands(two, actions);
    expect(two.commands().map((command) => command.id)).toEqual([
      "window.minimize",
      "window.maximize",
      "window.roll-up",
      "window.tile",
      "window.move-to-desktop",
      "window.close",
      "window.command-palette",
    ]);
    const rows = requireFixture(
      two.command("window.move-to-desktop"),
      'window-commands.test.ts:300: expected two.command("window.move-to-desktop")',
    ).getChildren();
    expect(rows.map((row) => row.getLabel())).toEqual(["Desktop 1", "Desktop 2"]);
    expect(rows.map((row) => row.isChecked())).toEqual([true, false]);
    rows[1].run();
    expect(calls).toEqual(["desktop:1"]);
    expect(rows.map((row) => row.isChecked())).toEqual([false, true]);
  } finally {
    host.dispose();
  }
});

test("move-to-desktop follows the desktops starting after the window mounted", async () => {
  const host = fixture();
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "Early" }, null);
    for (const command of win.commands()) win.removeCommand(command.id);
    const count = signal(1);
    const { actions } = fakeActions();
    const stop = addWindowCommands(win, { ...actions, desktops: () => desktops(count.get()) });
    expect(win.command("window.move-to-desktop")).toBeNull();
    const close = win.command("window.close");

    // The virtual desktops start: the row comes, in its place before Close.
    count.set(4);
    expect(win.commands().map((command) => command.id)).toEqual([
      "window.minimize",
      "window.maximize",
      "window.roll-up",
      "window.tile",
      "window.move-to-desktop",
      "window.close",
      "window.command-palette",
    ]);
    expect(win.command("window.close")).toBe(close);
    const rows = requireFixture(
      win.command("window.move-to-desktop"),
      'window-commands.test.ts:334: expected win.command("window.move-to-desktop")',
    ).getChildren();
    expect(rows.map((row) => row.getLabel())).toEqual([
      "Desktop 1",
      "Desktop 2",
      "Desktop 3",
      "Desktop 4",
    ]);

    // And they stop: it goes again.
    count.set(1);
    expect(win.command("window.move-to-desktop")).toBeNull();
    expect(win.command("window.close")).toBe(close);
    stop();
    expect(win.commands()).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("Move to Desktop added while a view is live outlasts its hot rebuild", async () => {
  const host = fixture();
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "Early" }, null);
    for (const command of win.commands()) win.removeCommand(command.id);
    const count = signal(1);
    const { actions } = fakeActions();
    addWindowCommands(win, { ...actions, desktops: () => desktops(count.get()) });
    const disposeView = widgetKernel(win).beginContentGeneration();
    win.addCommand(new Command("view.thing", "Thing"));
    // The desktops start while the view is live.
    count.set(3);
    expect(win.command("window.move-to-desktop")).not.toBeNull();
    disposeView();
    // The view's own command goes; the window system's stay, in order.
    expect(win.commands().map((command) => command.id)).toEqual([
      "window.minimize",
      "window.maximize",
      "window.roll-up",
      "window.tile",
      "window.move-to-desktop",
      "window.close",
      "window.command-palette",
    ]);
  } finally {
    host.dispose();
  }
});

test("the titlebar menu lists the Window commands, then later groups", async () => {
  const host = fixture();
  try {
    const win: Window = await host.mounts.mountWindow({ app: "probe", title: "App" }, null);
    const rows = requireFixture(
      windowFrameMenu(win),
      "window-commands.test.ts:386: expected windowFrameMenu(win)",
    ).items();
    expect(rows.map((row) => row.getText())).toEqual([
      "Minimize",
      "Maximize",
      "Roll Up",
      "Tile",
      "Close",
    ]);
    expect(rows[3].items().map((row) => row.getText())).toHaveLength(8);
    const { Command } = await import("../../../gui/commands.ts");
    win.addCommand(new Command("toolbar.show", "Hide Toolbar").group("Toolbar"));
    const grouped = requireFixture(
      windowFrameMenu(win, ["Window", "Toolbar"]),
      'window-commands.test.ts:397: expected windowFrameMenu(win, ["Window", "Toolbar"])',
    ).items();
    expect(grouped.map((row) => (row.isSeparator() ? "—" : row.getText()))).toEqual([
      "Minimize",
      "Maximize",
      "Roll Up",
      "Tile",
      "Close",
      "—",
      "Hide Toolbar",
    ]);
  } finally {
    host.dispose();
  }
});

test("no Toolbar commands without a declared toolbar, in the palette or the titlebar menu", async () => {
  const release = bindTestStorage(new Map());
  const host = fixture(true);
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "App" }, null);
    win.addCommand(new Command("doc.open", "Open…").group("File"));
    win.addCommand(new Command("bold", "Bold"));
    expect(win.command("toolbar.show")).toBeNull();
    expect(win.command("toolbar.customize")).toBeNull();
    expect(
      requireFixture(
        windowFrameMenu(win, ["Window", "Toolbar"]),
        'window-commands.test.ts:422: expected windowFrameMenu(win, ["Window", "Toolbar"])',
      )
        .items()
        .map((row) => row.getText()),
    ).not.toContain("Hide Toolbar");
    // Declaring one brings Customize Toolbar…; an empty one has nothing to
    // hide or show, so Hide/Show Toolbar waits until it holds something.
    win.toolbar([], { id: "main" });
    expect(win.command("toolbar.show")).toBeNull();
    expect(win.command("toolbar.customize")).not.toBeNull();
    const rows = (menu: ReturnType<typeof windowFrameMenu>) =>
      requireFixture(menu, "window-commands.test.ts:432: expected menu")
        .items()
        .map((row) => (row.isSeparator() ? "—" : row.getText()));
    expect(rows(windowFrameMenu(win, ["Window", "Toolbar"]))).not.toContain("Hide Toolbar");
    expect(rows(windowToolbarMenu(win))).toEqual(["Customize Toolbar…"]);
    // Only spacers is no more to show.
    win.setToolbarEntries(["separator", "flexible-space"]);
    expect(win.command("toolbar.show")).toBeNull();
    // Once it holds a command, Hide Toolbar comes, ahead of Customize.
    win.setToolbarEntries(["bold"]);
    expect(win.command("toolbar.show")?.getLabel()).toBe("Hide Toolbar");
    expect(rows(windowToolbarMenu(win))).toEqual(["Hide Toolbar", "Customize Toolbar…"]);
    expect(rows(windowFrameMenu(win, ["Window", "Toolbar"])).slice(-2)).toEqual([
      "Hide Toolbar",
      "Customize Toolbar…",
    ]);
    // Hidden, it still holds something: Show Toolbar stays.
    requireFixture(
      win.command("toolbar.show"),
      'window-commands.test.ts:447: expected win.command("toolbar.show")',
    ).run();
    expect(win.command("toolbar.show")?.getLabel()).toBe("Show Toolbar");
    win.setToolbarHidden(false);
    // Emptied again, the row goes.
    win.setToolbarEntries([]);
    expect(win.command("toolbar.show")).toBeNull();
    expect(win.command("toolbar.customize")).not.toBeNull();
  } finally {
    host.dispose();
    release();
  }
});

test("the Toolbar commands come with a declared toolbar, and toggle the strip", async () => {
  const release = bindTestStorage(new Map());
  const opened: unknown[] = [];
  const host = fixture(true, (win) => fixturePromise(() => void opened.push(win)));
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "App" }, null);
    // Only the frame's commands: no toolbar to show or customize.
    expect(win.command("toolbar.show")).toBeNull();
    expect(win.command("toolbar.customize")).toBeNull();

    win.addCommand(new Command("bold", "Bold").icon("format-bold"));
    // A command of the app's own is no toolbar.
    expect(win.command("toolbar.show")).toBeNull();

    win.toolbar(["bold"], { id: "main" });
    const show = requireFixture(
      win.command("toolbar.show"),
      'window-commands.test.ts:475: expected win.command("toolbar.show")',
    );
    const customize = requireFixture(
      win.command("toolbar.customize"),
      'window-commands.test.ts:476: expected win.command("toolbar.customize")',
    );
    expect(show.getGroup()).toBe("Toolbar");
    expect(customize.getGroup()).toBe("Toolbar");
    expect(customize.getLabel()).toBe("Customize Toolbar…");
    expect(win.commands().map((command) => command.id)).toEqual([
      ...WINDOW_IDS,
      ...EDIT_IDS,
      "app.about",
      "bold",
      "toolbar.show",
      "toolbar.customize",
    ]);
    expect(show.isEnabled()).toBe(true);
    expect(show.getLabel()).toBe("Hide Toolbar");
    show.run();
    expect(win.toolbarHidden()).toBe(true);
    expect(show.getLabel()).toBe("Show Toolbar");
    show.run();
    expect(win.toolbarHidden()).toBe(false);
    expect(show.getLabel()).toBe("Hide Toolbar");

    // Customizing a hidden toolbar shows it, then opens the sheet.
    win.setToolbarHidden(true);
    customize.run();
    expect(win.toolbarHidden()).toBe(false);
    expect(opened).toEqual([win]);

    // Both rows are in the titlebar menu and the strip's menu.
    expect(
      requireFixture(
        windowFrameMenu(win),
        "window-commands.test.ts:504: expected windowFrameMenu(win)",
      )
        .items()
        .map((row) => (row.isSeparator() ? "—" : row.getText()))
        .slice(-3),
    ).toEqual(["—", "Hide Toolbar", "Customize Toolbar…"]);
    expect(
      requireFixture(
        windowToolbarMenu(win),
        "window-commands.test.ts:510: expected windowToolbarMenu(win)",
      )
        .items()
        .map((row) => row.getText()),
    ).toEqual(["Hide Toolbar", "Customize Toolbar…"]);
  } finally {
    host.dispose();
    release();
  }
});

test("a failed sheet warns, and so does a window host with no Customize Toolbar", async () => {
  const release = bindTestStorage(new Map());
  const host = fixture(true, () => Promise.reject(new Error("no sheet")));
  const bare = fixture(true);
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "App" }, null);
    win.addCommand(new Command("bold", "Bold"));
    win.toolbar(["bold"], { id: "main" });
    requireFixture(
      win.command("toolbar.customize"),
      'window-commands.test.ts:531: expected win.command("toolbar.customize")',
    ).run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0][0])).toContain("Customize Toolbar");

    // A window whose host has no sheet: Customize Toolbar… says so rather
    // than doing nothing.
    const plain = await bare.mounts.mountWindow({ app: "probe", title: "Plain" }, null);
    plain.addCommand(new Command("bold", "Bold"));
    plain.toolbar(["bold"], { id: "main" });
    requireFixture(
      plain.command("toolbar.customize"),
      'window-commands.test.ts:541: expected plain.command("toolbar.customize")',
    ).run();
    expect(warnings).toHaveLength(2);
    expect(String(warnings[1][0])).toContain("has no Customize Toolbar");
  } finally {
    console.warn = warn;
    host.dispose();
    bare.dispose();
    release();
  }
});

test("every app window carries About and invokes WindowHost.showAbout", async () => {
  const opened: Window[] = [];
  const host = fixture(true, undefined, (win) => {
    opened.push(win);
    return Promise.resolve();
  });
  try {
    const win = await host.mounts.mountWindow({ app: "probe", title: "App" }, null);
    const about = requireFixture(win.command("app.about"), "expected app.about command");
    expect(about.getLabel()).toBe("About");
    expect(about.getIcon()).toBe("info-box");
    expect(about.isEnabled()).toBe(true);
    // About is not part of the titlebar right-click menu.
    const frameMenuLabels = requireFixture(windowFrameMenu(win), "expected windowFrameMenu(win)")
      .items()
      .map((row) => row.getText());
    expect(frameMenuLabels).not.toContain("About");
    // Running it delegates to WindowHost.showAbout.
    expect(about.run()).toBe(true);
    expect(opened).toEqual([win]);
  } finally {
    host.dispose();
  }
});
