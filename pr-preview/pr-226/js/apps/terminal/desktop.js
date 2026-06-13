// js/apps/terminal/desktop.js — the terminal's desktop handoff: the `desktop`
// dependency injected into the shared host-command registry
// (js/host-commands.js). `open` / `quit` go through the app registry (never a
// cross-app import). v1 handles app ids; path-opening is a follow-up.

import { openApp, quitApp, APPS } from "../../app-registry.js";

export const desktop = {
  async open(target) {
    if (APPS[target]) return openApp(target);
    throw new Error(`${target}: not an app`);
  },
  async quit(target) {
    if (APPS[target]) return quitApp(target);
    throw new Error(`${target}: not running`);
  },
};
