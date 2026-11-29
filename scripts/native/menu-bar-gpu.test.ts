// The macOS menu bar through a many-window app's own library: the
// description becomes NSApp's main menu (the app menu and Cycle Through
// Windows AppKit's own, Edit keeping what AppKit adds to it), an item chosen
// is app event 38 with its command id, and a key equivalent the menu bar
// takes runs once: SDL's copy of the key never reaches the window. Needs
// YORE_SKIA_FFI_LIBRARY and YORE_SKIA_GPU_TESTS=1 (and a Mac).
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import type {
  NativeAppMenuTestHooks,
  NativeSkiaApp,
  NativeSkiaAppEvent,
  NativeSkiaWindow,
  NativeTestKeyPress,
} from "../../sdk/platform/native/skia/objects.ts";
import {
  menuBarJson,
  type MenuBarDescription,
  type MenuBarItem,
} from "../../sdk/platform/native/macos/menu-bar.ts";
import { required } from "../../sdk/std/testing/required.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest =
  library && process.env.YORE_SKIA_GPU_TESTS === "1" && process.platform === "darwin"
    ? test
    : test.skip;

interface SnapshotItem {
  readonly title?: string;
  readonly key?: string;
  readonly modifiers?: string[];
  readonly enabled?: boolean;
  readonly checked?: boolean;
  readonly action?: string;
  readonly command?: string;
  readonly own?: boolean;
  readonly alternate?: boolean;
  readonly hidden?: boolean;
  readonly separator?: boolean;
  readonly items?: SnapshotItem[];
}
interface Snapshot {
  readonly menus: SnapshotItem[];
  readonly windowsMenu: string | null;
  readonly helpMenu: string | null;
  readonly services: boolean;
}

const item = (
  id: string,
  label: string,
  shortcut: string | null,
  enabled = true,
  checked: boolean | null = null,
): MenuBarItem => ({ id, label, shortcut, enabled, checked });
const separator: MenuBarItem = {
  id: null,
  label: "",
  shortcut: null,
  enabled: false,
  checked: null,
  separator: true,
};

function description(undoLabel = "Undo", extraEdit: readonly MenuBarItem[] = []) {
  return {
    appLabel: "Probe",
    menus: [
      { title: "File", role: "file", items: [item("doc.save", "Save…", "mod+s")] },
      {
        title: "Edit",
        role: "edit",
        items: [
          item("edit.undo", undoLabel, "mod+z"),
          item("edit.redo", "Redo", "mod+shift+z", false),
          separator,
          item("edit.copy", "Copy", "mod+c"),
          ...extraEdit,
        ],
      },
      {
        title: "View",
        role: null,
        items: [
          item("view.wrap", "Word Wrap", null, true, true),
          item("view.zoom-in", "Zoom In", "mod++"),
          {
            id: null,
            label: "Panels",
            shortcut: null,
            enabled: true,
            checked: null,
            children: [item("view.panel.a", "Panel A", null, true, false)],
          },
        ],
      },
      {
        title: "Window",
        role: "window",
        items: [
          item("window.minimize", "Minimize", "ctrl+alt+arrowdown"),
          item("window.close", "Close", "mod+w"),
        ],
      },
      { title: "Help", role: "help", items: [] },
    ],
  } satisfies MenuBarDescription;
}

/** Pumps the app (AppKit settles its menus on the run loop) and returns its
 *  events. */
async function settle(app: NativeSkiaApp, rounds = 4) {
  const events: NativeSkiaAppEvent[] = [];
  for (let i = 0; i < rounds; i++) {
    events.push(...app.events());
    await Bun.sleep(20);
  }
  return events;
}

const snapshot = (hooks: NativeAppMenuTestHooks) => JSON.parse(hooks.snapshot()) as Snapshot;
const menuNamed = (menus: SnapshotItem[], title: string) =>
  required(menus.find((menu) => menu.title === title)?.items, `menu-bar-gpu: the ${title} menu`);
// AppKit's alternates (a row with another key, shown while it is held) and
// hidden rows are not what the menu shows.
const visible = (items: SnapshotItem[]) => items.filter((each) => !each.alternate && !each.hidden);
const commands = (events: NativeSkiaAppEvent[]) =>
  events.filter((event) => event.values[0] === 38).map((event) => event.text);
const keyDowns = (events: NativeSkiaAppEvent[], window: NativeSkiaWindow) =>
  events.filter((event) => event.values[0] === 6 && event.window === window).length;

function withApp(
  run: (
    app: NativeSkiaApp,
    hooks: NativeAppMenuTestHooks,
    window: NativeSkiaWindow,
  ) => Promise<void>,
) {
  return async () => {
    const owner = createNativeSkia(required(library, "menu-bar-gpu: library"));
    try {
      const app = owner.createApp(5);
      try {
        const window = app.createWindow({ width: 120, height: 80, hidden: true });
        await run(app, required(app.menuTestHooks, "menu-bar-gpu: test hooks"), window);
      } finally {
        app.dispose();
      }
    } finally {
      owner.dispose();
    }
  };
}

gpuTest(
  "the description becomes the main menu: AppKit's app menu first, roles registered, Edit keeps AppKit's items",
  withApp(async (app, hooks) => {
    app.setMenu(menuBarJson(description()));
    await settle(app);
    const shot = snapshot(hooks);
    expect(shot.menus.map((menu) => menu.title)).toEqual([
      "Probe",
      "File",
      "Edit",
      "View",
      "Window",
      "Help",
    ]);
    expect(shot.windowsMenu).toBe("Window");
    expect(shot.helpMenu).toBe("Help");
    expect(shot.services).toBe(true);
    const appMenu = visible(menuNamed(shot.menus, "Probe"));
    expect(
      appMenu
        .filter((each) => !each.separator)
        .map((each) => [each.title, each.key, each.modifiers]),
    ).toEqual([
      ["About Probe", "", []],
      ["Services", "", []],
      ["Hide Probe", "h", ["cmd"]],
      ["Hide Others", "h", ["alt", "cmd"]],
      ["Show All", "", []],
      ["Quit Probe", "q", ["cmd"]],
    ]);
    const edit = visible(menuNamed(shot.menus, "Edit"));
    expect(edit.slice(0, 4).map((each) => each.title ?? "---")).toEqual([
      "Undo",
      "Redo",
      "---",
      "Copy",
    ]);
    expect(edit[0]).toMatchObject({ key: "z", modifiers: ["cmd"], enabled: true, own: true });
    expect(edit[1]).toMatchObject({ key: "z", modifiers: ["shift", "cmd"], enabled: false });
    expect(edit.filter((each) => each.title === "Start Dictation…")).toHaveLength(1);
    expect(edit.filter((each) => each.title === "Emoji & Symbols")).toHaveLength(1);
    const view = visible(menuNamed(shot.menus, "View"));
    expect(view[0]).toMatchObject({ title: "Word Wrap", checked: true, key: "" });
    expect(view[1]).toMatchObject({ title: "Zoom In", key: "+", modifiers: ["cmd"] });
    expect(view[2]?.items?.[0]).toMatchObject({ title: "Panel A", command: "view.panel.a" });
    const windowMenu = visible(menuNamed(shot.menus, "Window"));
    expect(windowMenu[0]).toMatchObject({
      title: "Minimize",
      key: String.fromCharCode(0xf701),
      modifiers: ["ctrl", "alt"],
    });
    expect(windowMenu[1]).toMatchObject({ title: "Close", key: "w", modifiers: ["cmd"] });
    expect(windowMenu.find((each) => each.title === "Cycle Through Windows")).toMatchObject({
      key: "`",
      modifiers: ["cmd"],
      action: "cycleWindows:",
    });
  }),
  30_000,
);

gpuTest(
  "a new description updates the menus in place: a label follows, and AppKit's Edit items are neither lost nor doubled",
  withApp(async (app, hooks) => {
    app.setMenu(menuBarJson(description()));
    await settle(app);
    app.setMenu(menuBarJson(description("Undo Typing")));
    await settle(app);
    // A change of shape: an item more in Edit.
    app.setMenu(
      menuBarJson(description("Undo Typing", [item("edit.select-all", "Select All", "mod+a")])),
    );
    await settle(app);
    const edit = visible(menuNamed(snapshot(hooks).menus, "Edit"));
    expect(edit.filter((each) => each.own).map((each) => each.title ?? "---")).toEqual([
      "Undo Typing",
      "Redo",
      "---",
      "Copy",
      "Select All",
    ]);
    expect(edit.filter((each) => each.title === "Start Dictation…")).toHaveLength(1);
    expect(edit.filter((each) => each.title === "Emoji & Symbols")).toHaveLength(1);
  }),
  30_000,
);

gpuTest(
  "choosing an item queues its command once; a disabled one queues nothing",
  withApp(async (app, hooks) => {
    app.setMenu(menuBarJson(description()));
    await settle(app);
    const shot = snapshot(hooks);
    const edit = shot.menus.findIndex((menu) => menu.title === "Edit");
    expect(hooks.choose([edit, 0])).toBe(true);
    expect(hooks.choose([edit, 1])).toBe(false);
    const view = shot.menus.findIndex((menu) => menu.title === "View");
    expect(hooks.choose([view, 2, 0])).toBe(true);
    expect(commands(await settle(app))).toEqual(["edit.undo", "view.panel.a"]);
  }),
  30_000,
);

gpuTest(
  "a key the menu bar takes runs once, from the menu; a key it does not take reaches the window",
  withApp(async (app, hooks, window) => {
    app.setMenu(menuBarJson(description()));
    await settle(app);
    const press = async (key: Omit<NativeTestKeyPress, "window">) => {
      hooks.press({ ...key, window });
      const events = await settle(app, 2);
      return { commands: commands(events), keys: keyDowns(events, window) };
    };
    // ⌘Z: Undo, from the menu only.
    expect(await press({ scancode: 29, keyCode: 6, characters: "z", modifiers: ["cmd"] })).toEqual({
      commands: ["edit.undo"],
      keys: 0,
    });
    // ⇧⌘Z: Redo is disabled. The menu bar takes nothing (not Undo either), so
    // the key goes on to the window.
    expect(
      await press({ scancode: 29, keyCode: 6, characters: "Z", modifiers: ["cmd", "shift"] }),
    ).toEqual({ commands: [], keys: 1 });
    // ⌘+ (⇧⌘= on a US keyboard).
    expect(
      await press({ scancode: 46, keyCode: 24, characters: "+", modifiers: ["cmd", "shift"] }),
    ).toEqual({ commands: ["view.zoom-in"], keys: 0 });
    // ⌃⌥↓.
    expect(
      await press({
        scancode: 81,
        keyCode: 125,
        characters: String.fromCharCode(0xf701),
        modifiers: ["ctrl", "alt"],
      }),
    ).toEqual({ commands: ["window.minimize"], keys: 0 });
    // ⌘K: no item has it.
    expect(await press({ scancode: 14, keyCode: 40, characters: "k", modifiers: ["cmd"] })).toEqual(
      { commands: [], keys: 1 },
    );
    // Typed z, then ⌘Z, both read in one pump: only ⌘Z's key-down is the
    // menu bar's; the typed z (no modifiers) still reaches the window.
    hooks.press({
      window,
      scancode: 29,
      keyCode: 6,
      characters: "z",
      modifiers: [],
      sdlOnly: true,
    });
    hooks.press({ window, scancode: 29, keyCode: 6, characters: "z", modifiers: ["cmd"] });
    const both = await settle(app, 2);
    expect(commands(both)).toEqual(["edit.undo"]);
    const reached = both.filter((event) => event.values[0] === 6 && event.window === window);
    expect(reached.map((event) => event.values[8])).toEqual([0]);
    // A plain key is never the menu bar's.
    expect(await press({ scancode: 29, keyCode: 6, characters: "z", modifiers: [] })).toEqual({
      commands: [],
      keys: 1,
    });
  }),
  30_000,
);

// The app's own Quit runs in a child process: an app whose quit were not
// held would end the test runner with it.
const QUIT_PROBE = `
import { createNativeSkia } from ${JSON.stringify(new URL("../../sdk/platform/native/skia/ffi.ts", import.meta.url).pathname)};
import { menuBarJson } from ${JSON.stringify(new URL("../../sdk/platform/native/macos/menu-bar.ts", import.meta.url).pathname)};
const owner = createNativeSkia(process.env.YORE_SKIA_FFI_LIBRARY);
const app = owner.createApp(5);
const window = app.createWindow({ width: 120, height: 80, hidden: true });
app.setMenu(menuBarJson({ appLabel: "Probe", menus: [] }));
const pump = async (rounds) => {
  const kinds = [];
  for (let i = 0; i < rounds; i++) {
    for (const event of app.events()) kinds.push(event.values[0]);
    await Bun.sleep(20);
  }
  return kinds.filter((kind) => kind === 1 || kind === 37);
};
await pump(5);
const shot = JSON.parse(app.menuTestHooks.snapshot());
const quit = shot.menus[0].items.findIndex((each) => each.title === "Quit Probe");
console.log("menu " + JSON.stringify({ chosen: app.menuTestHooks.choose([0, quit]), quits: await pump(20) }));
app.menuTestHooks.press({ window, scancode: 20, keyCode: 12, characters: "q", modifiers: ["cmd"] });
console.log("key " + JSON.stringify({ quits: await pump(20) }));
console.log("alive");
app.dispose();
owner.dispose();
`;

gpuTest(
  "the app menu's Quit is the same app quit as ⌘Q: SDL's quit, and the app keeps running to decide it",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "yore-menu-quit-"));
    try {
      const script = join(folder, "quit-probe.ts");
      writeFileSync(script, QUIT_PROBE);
      const child = Bun.spawn([process.execPath, script], {
        env: process.env,
        stdout: "pipe",
        stderr: "pipe",
      });
      const output = await new Response(child.stdout).text();
      await child.exited;
      const line = (prefix: string) =>
        JSON.parse(
          required(
            output.split("\n").find((each) => each.startsWith(prefix + " ")),
            `menu-bar-gpu: the ${prefix} line in ${output}`,
          ).slice(prefix.length + 1),
        ) as { chosen?: boolean; quits: number[] };
      const menu = line("menu");
      const key = line("key");
      expect(menu.chosen).toBe(true);
      // SDL's quit (event 1), which the window host hands to the app
      // runtime's quit; neither is the held quit Apple Event (37), which
      // only another process (the Dock, a logout) sends.
      expect(menu.quits).toEqual([1]);
      expect(key.quits).toEqual([1]);
      expect(output).toContain("alive");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  30_000,
);
