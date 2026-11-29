// Retro's direct controls and game stage. The driver fills the gallery and
// swaps it for a fresh emulator frame when a cartridge starts.
import {
  Box,
  StatusBar,
  signal,
  foregroundColor as fg,
  hexColor as hex,
  windowColor as bgWindow,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";

export type RetroView = MountedView<RetroViewControls>;

interface RetroViewControls {
  root: Window;
  stageHost: Box;
  parentWindow: Window;
  /** The window's commands. The driver gives them their behaviour
   *  (`onRun`) and keeps their enabled state, label and glyph current. */
  commands: {
    games: Command;
    open: Command;
    pause: Command;
    reset: Command;
    save: Command;
    load: Command;
    mute: Command;
    about: Command;
  };
  setStatus(text: string): void;
}

function retroView(cx: ViewCx): RetroViewControls {
  const status = signal("Choose a game");
  // Every command but Games and Open ROM… needs a running game; the driver
  // flips these as games start and stop. Open ROM… is the only one with a
  // chord: while a game has focus its canvas captures the keyboard, so window
  // shortcuts stand down there and the guest keeps every key.
  const command = (id: string, label: string, icon: string, group: string) =>
    new Command("retro." + id, label).icon(icon).group(group).enabled(false);
  const commands = {
    games: command("games", "Games", "gamepad", "Game"),
    open: command("open", "Open ROM…", "folder", "Game").shortcut("mod+o").enabled(true),
    pause: command("pause", "Pause", "pause", "Emulation"),
    reset: command("reset", "Reset", "reload", "Emulation"),
    save: command("save-state", "Save State", "download", "Emulation"),
    load: command("load-state", "Load State", "upload", "Emulation"),
    mute: command("mute", "Mute", "volume-2", "Emulation"),
    about: command("about", "About Retro", "info-box", "Help").enabled(true),
  };
  for (const c of Object.values(commands)) cx.window.addCommand(c);
  // About is not a game control, so it sits in the title list rather than the
  // toolbar.
  cx.window.titleCommands(["retro.about"]);
  cx.window.toolbar(
    [
      "retro.games",
      "retro.open",
      "separator",
      "retro.pause",
      "retro.reset",
      "retro.save-state",
      "retro.load-state",
      "retro.mute",
    ],
    { id: "main" },
  );
  const stageHost = new Box().grow().minW(0).minH(0).relative().background(hex("#1a1c2c"));
  cx.window
    .flexCol()
    .fill()
    .background(bgWindow())
    .foreground(fg())
    .children([stageHost, new StatusBar().bindText(status)]);
  return {
    root: cx.window,
    stageHost,
    parentWindow: cx.window,
    commands,
    setStatus: (text) => {
      status.set(text);
    },
  };
}

export function buildRetroView(window: Window): RetroView {
  return mountView(window, retroView);
}
