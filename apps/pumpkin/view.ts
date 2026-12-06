// Pumpkin body view — full-bleed retained stage host with title-palette
// commands for PRC/PDB install, Desktop/Handheld DIA mode toggle, folder
// shortcut, and restart. No toolbar or statusbar chrome.

import { Box, hexColor as hex, signal, type Signal, type Window } from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";

export interface PumpkinCommands {
  install: Command;
  modeDesktop: Command;
  modeHandheld: Command;
  openFolder: Command;
  restart: Command;
}

export interface PumpkinViewControls {
  root: Window;
  stageHost: Box;
  commands: PumpkinCommands;
  desktopChecked: Signal<boolean>;
  handheldChecked: Signal<boolean>;
}

export type PumpkinView = MountedView<PumpkinViewControls>;

function pumpkinView(cx: ViewCx): PumpkinViewControls {
  const desktopChecked = signal(true);
  const handheldChecked = signal(false);

  const commands: PumpkinCommands = {
    install: new Command("pumpkin.install", "Install PRC / PDB…").icon("download").group("File"),
    modeDesktop: new Command("pumpkin.mode-desktop", "Desktop Mode (800×600)")
      .group("Display")
      .indicator("radio")
      .bindChecked(desktopChecked),
    modeHandheld: new Command("pumpkin.mode-handheld", "Handheld Mode (Graffiti DIA)")
      .group("Display")
      .indicator("radio")
      .bindChecked(handheldChecked),
    openFolder: new Command("pumpkin.open-folder", "Open Palm Folder").icon("folder").group("File"),
    restart: new Command("pumpkin.restart", "Restart PumpkinOS").icon("reload").group("Emulation"),
  };

  for (const cmd of [
    commands.install,
    commands.modeDesktop,
    commands.modeHandheld,
    commands.openFolder,
    commands.restart,
  ]) {
    cx.window.addCommand(cmd);
  }
  cx.window.titleCommands([
    "pumpkin.install",
    "pumpkin.mode-desktop",
    "pumpkin.mode-handheld",
    "pumpkin.open-folder",
    "pumpkin.restart",
  ]);

  const stageHost = new Box().grow().minW(0).minH(0).relative().clip().background(hex("#000"));
  cx.window.fill().p(0).background(hex("#000")).child(stageHost);

  return {
    root: cx.window,
    stageHost,
    commands,
    desktopChecked,
    handheldChecked,
  };
}

export function buildPumpkinView(window: Window): PumpkinView {
  return mountView(window, pumpkinView);
}
