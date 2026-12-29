// window-commands.ts — the Window commands every app window carries, and the
// menus built from them. Minimize, Maximize/Restore, Roll Up/Unroll, Tile ▸,
// Move to Desktop ▸, Close and Command Palette (⌘/Ctrl+Shift+P, which neither
// the palette nor the titlebar menu lists) are ordinary `Command`s in group "Window", so the
// title palette, the Maximize button's right-click menu and the titlebar's
// right-click menu all list the same rows. Each has a ⌃⌥ key
// (`WINDOW_COMMAND_CHORDS`), so every row shows one. The window system registers them
// when it mounts an app window (never a dialog, sheet or alert), through
// `windowSystem(win).addCommand`, so no content generation takes them away —
// a view rebuild keeps them, Move to Desktop ▸ added later included.

import { batch, effect, root, untrack, type Dispose } from "../../../std/signal.ts";
import { Command } from "../../../gui/commands.ts";
import { Menu, type Window } from "../../../gui/toolkit.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import { APP_ABOUT_ID, COMMAND_PALETTE_ID } from "../../../gui/internal/palette-model.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { hostServicesOf } from "../../../gui/internal/host-services.ts";
import { TOOLBAR_SPACERS } from "../../../gui/internal/toolbar-arrangement.ts";
import { APPS } from "../../apps.ts";
import type { DesktopInfo } from "../../desktops.ts";

/** The group the Window commands are filed under. */
export const WINDOW_COMMAND_GROUP = "Window";

/** The group the Toolbar commands (Show/Hide Toolbar, Customize Toolbar…) are filed under. */
export const TOOLBAR_COMMAND_GROUP = "Toolbar";

/** The group app-wide system commands (About) are filed under. */
export const APP_COMMAND_GROUP = "App";

/**
 * The command groups the titlebar's right-click menu lists, in order, with a
 * rule between groups.
 */
export const FRAME_MENU_GROUPS: readonly string[] = [WINDOW_COMMAND_GROUP, TOOLBAR_COMMAND_GROUP];

/** The keys of the Window commands: ⌃⌥ (Ctrl+Alt), like the desktop's own
 *  ⌃⌥←/→ (next and previous desktop). A browser keeps ⌘W/Ctrl+W and ⌘M for
 *  itself, so those can never be ours. Shift keeps Close separate from the
 *  non-Mac browser-tab alternate Ctrl+Alt+W for an app's mod+w. */
export const WINDOW_COMMAND_CHORDS: Readonly<Record<string, string>> = {
  "window.minimize": "ctrl+alt+arrowdown",
  "window.maximize": "ctrl+alt+arrowup",
  "window.roll-up": "ctrl+alt+r",
  "window.tile-left": "ctrl+alt+shift+arrowleft",
  "window.tile-right": "ctrl+alt+shift+arrowright",
  "window.tile-top": "ctrl+alt+shift+arrowup",
  "window.tile-bottom": "ctrl+alt+shift+arrowdown",
  "window.close": "ctrl+alt+shift+w",
};

/** The tile regions, with their labels and glyphs. One set of labels for
 *  Tile ▸ and the Maximize button's menu (the spec's: the row above says
 *  Tile, and the corners never said Tile Window). */
export const TILE_REGIONS: readonly {
  readonly region: string;
  readonly label: string;
  readonly icon: string;
}[] = [
  { region: "left", label: "Left", icon: "snap-left" },
  { region: "right", label: "Right", icon: "snap-right" },
  { region: "top", label: "Top", icon: "snap-top" },
  { region: "bottom", label: "Bottom", icon: "snap-bottom" },
  { region: "top-left", label: "Top Left", icon: "snap-top-left" },
  { region: "top-right", label: "Top Right", icon: "snap-top-right" },
  { region: "bottom-left", label: "Bottom Left", icon: "snap-bottom-left" },
  { region: "bottom-right", label: "Bottom Right", icon: "snap-bottom-right" },
];

/** What the Window commands do: the window system's own operations. */
export interface WindowCommandActions {
  minimize(win: Window): unknown;
  toggleMaximize(win: Window): unknown;
  toggleCollapse(win: Window): unknown;
  snap(win: Window, region: string): unknown;
  /** The region the window is tiled to, or null (a reactive read). */
  snapRegion(win: Window): string | null;
  close(win: Window): unknown;
  /** The virtual desktops (a reactive read). */
  desktops(): readonly DesktopInfo[];
  /** The desktop the window is on (a reactive read). */
  windowDesktop(win: Window): number;
  moveToDesktop(win: Window, index: number): unknown;
}

/**
 * Adds the Window commands to `win`, in palette order. Their labels and marks
 * follow the window (Restore while maximized, the current tile, the current
 * desktop); the returned disposer stops following and removes them.
 */
export function addWindowCommands(win: Window, actions: WindowCommandActions): Dispose {
  const system = frameSystem(win);
  const stops: Dispose[] = [];
  const commands: Command[] = [];
  const add = (command: Command) => {
    command.group(WINDOW_COMMAND_GROUP);
    const chord = WINDOW_COMMAND_CHORDS[command.id];
    if (chord) command.shortcut(chord);
    commands.push(command);
  };

  add(
    new Command("window.minimize", "Minimize")
      .icon("minus")
      .enabled(win.canMinimize())
      .onRun(() => actions.minimize(win)),
  );

  const maximize = new Command("window.maximize", "Maximize")
    .icon("expand")
    .onRun(() => actions.toggleMaximize(win));
  stops.push(
    effect(() => {
      maximize.label(system.watchFrameState()?.maximized ? "Restore" : "Maximize");
    }),
    effect(() => void maximize.enabled(win.canMaximize())),
  );
  add(maximize);

  if (system.canCollapse()) {
    const rollUp = new Command("window.roll-up", "Roll Up")
      .icon("arrow-bar-up")
      .onRun(() => actions.toggleCollapse(win));
    stops.push(
      effect(() => {
        rollUp.label(system.watchFrameState()?.collapsed ? "Unroll" : "Roll Up");
      }),
    );
    add(rollUp);
  }

  const tiles = TILE_REGIONS.map(({ region, label, icon }) => {
    const tile = new Command(`window.tile-${region}`, label)
      .icon(icon)
      .group(WINDOW_COMMAND_GROUP)
      .shortcut(WINDOW_COMMAND_CHORDS[`window.tile-${region}`] ?? null)
      .onRun(() => actions.snap(win, region));
    stops.push(
      effect(() => void tile.checked(actions.snapRegion(win) === region)),
      effect(() => void tile.enabled(win.canMaximize())),
    );
    return tile;
  });
  const tile = new Command("window.tile", "Tile").icon("grid-2x2").submenu(tiles);
  stops.push(effect(() => void tile.enabled(win.canMaximize())));
  add(tile);

  // Move to Desktop ▸ comes and goes with the desktops (there is none until
  // the virtual desktops start, and a window can mount before they do), so
  // it and the commands after it are (re)placed by an effect below.
  const firstLate = commands.length;
  add(
    new Command("window.close", "Close")
      .icon("close")
      .enabled(win.canClose())
      .onRun(() => actions.close(win)),
  );

  // ⌘/Ctrl+Shift+P: the window's Command Palette. Not a row of the palette
  // itself, nor of the titlebar's right-click menu.
  add(
    new Command(COMMAND_PALETTE_ID, "Command Palette")
      .icon("search")
      .shortcut("mod+shift+p")
      .onRun(() => void win.openCommandPalette()),
  );

  for (const command of commands) system.addCommand(command);

  // The commands after Move to Desktop ▸ (Close, Command Palette): taken off
  // and put back after it whenever it comes or goes, so the order holds.
  const after = commands.slice(firstLate);
  let moveTo: { command: Command; stop: Dispose } | null = null;
  const placeMoveTo = (count: number) => {
    const old = moveTo;
    moveTo = null;
    if (old) {
      old.stop();
      if (win.command(old.command.id) === old.command) win.removeCommand(old.command.id);
    }
    if (count <= 1) return;
    root((stop) => {
      const desktops = untrack(() => actions.desktops());
      const rows = desktops.map(({ index, label }) => {
        const row = new Command(`window.move-to-desktop-${String(index + 1)}`, label)
          .group(WINDOW_COMMAND_GROUP)
          .onRun(() => actions.moveToDesktop(win, index));
        effect(() => void row.checked(actions.windowDesktop(win) === index));
        return row;
      });
      const command = new Command("window.move-to-desktop", "Move to Desktop")
        .icon("monitor")
        .group(WINDOW_COMMAND_GROUP)
        .submenu(rows);
      moveTo = { command, stop };
    });
    for (const command of after)
      if (win.command(command.id) === command) win.removeCommand(command.id);
    const readInstalled = () => moveTo;
    const installed = readInstalled();
    if (!installed) throw new Error("Move-to-desktop command was not installed");
    system.addCommand(installed.command);
    for (const command of after) system.addCommand(command);
  };
  let placed = -1;
  stops.push(
    effect(() => {
      const count = actions.desktops().length;
      if (count === placed) return;
      placed = count;
      untrack(() => {
        batch(() => {
          placeMoveTo(count);
        });
      });
    }),
  );

  return () => {
    for (const stop of stops.splice(0)) stop();
    placeMoveTo(0);
    for (const command of commands)
      if (win.command(command.id) === command) win.removeCommand(command.id);
  };
}

/**
 * Gives `win` the Toolbar commands while it declares a toolbar
 * (`Window.toolbar`): Customize Toolbar…, and — while the arrangement holds
 * something to show — Show/Hide Toolbar. A window without a toolbar has none
 * to show or customize, and an empty one none to hide, so neither the
 * palette nor the titlebar's right-click menu offers those rows then.
 * Customize Toolbar… shows a hidden toolbar and opens the sheet (the
 * desktop's Customize Toolbar host, and a warning when none is installed).
 * The returned disposer stops watching and removes them.
 */
export function addToolbarCommands(win: Window): Dispose {
  const system = frameSystem(win);
  let made: { show: Command; customize: Command; stop: Dispose } | null = null;
  const make = () => {
    const show = new Command("toolbar.show", "Hide Toolbar")
      .icon("eye-off")
      .group(TOOLBAR_COMMAND_GROUP)
      .onRun(() => void win.setToolbarHidden(!win.toolbarHidden()));
    const customize = new Command("toolbar.customize", "Customize Toolbar…")
      .icon("tool-case")
      .group(TOOLBAR_COMMAND_GROUP)
      .onRun(() => {
        win.setToolbarHidden(null);
        // The sheet is the window host's: that of the environment the window
        // is shown in.
        const environment = widgetKernel(win).environment;
        const windows = environment ? hostServicesOf(environment).windows : undefined;
        if (!windows?.customizeToolbar) {
          console.warn(
            "[toolbar] Customize Toolbar has no sheet: the window's host has no Customize Toolbar (WindowHost.customizeToolbar)",
          );
          return;
        }
        windows.customizeToolbar(win).catch((error: unknown) => {
          console.warn("[toolbar] the Customize Toolbar sheet failed", error);
        });
      });
    // Its label follows the window's toolbar; its own root, since the watch
    // below re-runs as the declaration and the arrangement change.
    const stop = root((dispose) => {
      effect(() => {
        const hidden = win.toolbarHidden();
        show.label(hidden ? "Show Toolbar" : "Hide Toolbar").icon(hidden ? "eye" : "eye-off");
      });
      return dispose;
    });
    return { show, customize, stop };
  };
  /** Puts exactly `wanted` on the window, in that order (Show before Customize). */
  const place = (wanted: readonly Command[]) => {
    if (!made) return;
    const present = [made.show, made.customize].filter((c) => win.command(c.id) === c);
    if (present.length === wanted.length && present.every((c, i) => c === wanted[i])) return;
    for (const command of present) win.removeCommand(command.id);
    for (const command of wanted) system.addCommand(command);
  };
  const stop = effect(() => {
    const declared = system.toolbarDefaults() !== null;
    // Hide/Show needs something to hide: a command or an item, not just
    // separators and spaces (the strip draws nothing for those).
    const holds = declared && win.toolbarEntries().some((entry) => !TOOLBAR_SPACERS.has(entry));
    untrack(() => {
      if (!declared && !made) return;
      made ??= make();
      place(!declared ? [] : holds ? [made.show, made.customize] : [made.customize]);
    });
  });
  return () => {
    stop();
    place([]);
    made?.stop();
  };
}

/**
 * Gives `win` the system About command (`app.about`) shown at the foot of its
 * Command Palette. Its label names the app (`About <Label>`) when the window's
 * app is registered in `APPS`, else `About`. Running it asks the window's host
 * (`WindowHost.showAbout`) to open the About dialog.
 */
export function addAboutCommand(win: Window): Dispose {
  const system = frameSystem(win);
  const appId = win.app();
  const appLabel = appId ? APPS[appId]?.label : undefined;
  const label = appLabel ? `About ${appLabel}` : "About";
  const about = new Command(APP_ABOUT_ID, label)
    .icon("info-box")
    .group(APP_COMMAND_GROUP)
    .onRun(() => {
      const environment = widgetKernel(win).environment;
      const windows = environment ? hostServicesOf(environment).windows : undefined;
      if (!windows?.showAbout) {
        console.warn(
          "[about] About has no dialog: the window's host has no About dialog (WindowHost.showAbout)",
        );
        return;
      }
      windows.showAbout(win).catch((error: unknown) => {
        console.warn("[about] the About dialog failed", error);
      });
    });
  system.addCommand(about);
  return () => {
    if (win.command(about.id) === about) win.removeCommand(about.id);
  };
}

/** The toolbar strip's right-click menu: the window's Toolbar commands. */
export function windowToolbarMenu(win: Window): Menu | null {
  return windowFrameMenu(win, [TOOLBAR_COMMAND_GROUP]);
}

/** The Maximize button's right-click menu: Maximize/Restore, then the Tile rows. */
export function windowSnapMenu(win: Window): Menu | null {
  const tile = win.command("window.tile");
  if (!tile) return null;
  const menu = new Menu();
  const maximize = win.command("window.maximize");
  if (maximize) menu.add(maximize.menuItem()).add(new Menu().separator());
  for (const child of tile.getChildren()) menu.add(child.menuItem());
  return menu;
}

/**
 * The titlebar's right-click menu: the window's commands in `groups`, each
 * group in the order its commands were added, with a rule between groups.
 * Null when the window has none of them.
 */
export function windowFrameMenu(
  win: Window,
  groups: readonly string[] = FRAME_MENU_GROUPS,
): Menu | null {
  const menu = new Menu();
  let rows = 0;
  for (const group of groups) {
    const commands = win
      .commands()
      .filter((command) => command.getGroup() === group && command.id !== COMMAND_PALETTE_ID);
    if (!commands.length) continue;
    if (rows) menu.add(new Menu().separator());
    for (const command of commands) menu.add(command.menuItem());
    rows += commands.length;
  }
  return rows ? menu : null;
}
