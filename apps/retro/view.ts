// Retro's direct controls and game stage. The driver fills the gallery and
// swaps it for a fresh emulator frame when a cartridge starts.
import {
  Box,
  Button,
  StatusBar,
  Toolbar,
  ToolbarSeparator,
  signal,
  foregroundColor as fg,
  hexColor as hex,
  windowColor as bgWindow,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

export interface RetroView {
  root: Window;
  stageHost: Box;
  parentWindow: Window;
  buttons: {
    games: Button;
    open: Button;
    pause: Button;
    reset: Button;
    save: Button;
    load: Button;
    mute: Button;
    about: Button;
  };
  setStatus(text: string): void;
  dispose(): void;
}

function retroView(cx: ViewCx): Omit<RetroView, "dispose"> {
  const status = signal("Choose a game");
  const tool = (icon: string, label: string) =>
    new Button().look("tool").icon(icon).tooltip(label).ariaLabel(label);
  const buttons = {
    games: tool("gamepad", "Games"),
    open: tool("folder", "Open ROM…"),
    pause: tool("pause", "Pause"),
    reset: tool("reload", "Reset"),
    save: tool("download", "Save State"),
    load: tool("upload", "Load State"),
    mute: tool("volume-2", "Mute"),
    about: tool("info-box", "About Retro"),
  };
  const toolbar = new Toolbar().children([
    buttons.games,
    buttons.open,
    new ToolbarSeparator(),
    buttons.pause,
    buttons.reset,
    buttons.save,
    buttons.load,
    buttons.mute,
    new ToolbarSeparator(),
    buttons.about,
  ]);
  const stageHost = new Box().grow().minW(0).minH(0).relative().background(hex("#1a1c2c"));
  cx.window
    .flexCol()
    .fill()
    .background(bgWindow())
    .foreground(fg())
    .children([toolbar, stageHost, new StatusBar().bindText(status)]);
  return {
    root: cx.window,
    stageHost,
    parentWindow: cx.window,
    buttons,
    setStatus: (text) => status.set(text),
  };
}

export function buildRetroView(window: Window): RetroView {
  return mountView(window, retroView);
}
