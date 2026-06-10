// js/apps/linux/index.js — the Linux app (ticket #74, V2, docs/linux.md §13).
//
// Launching it opens a terminal window backed by a real linux-wasm kernel
// instead of the V1 JS shell: the kernel boots, mounts pc's VFS at /mnt/pc over
// 9P (trans_cb), and drops into BusyBox. It REUSES the Terminal app's window +
// xterm renderer via the published `openWith({ sessionFactory })` intent
// (reached through loadAppModule — never a cross-app import), passing
// openLinuxSession as the backend. The window is owned by this app (app:"linux")
// so its lifecycle (and the kernel it carries) is ours.
//
// PoC scope: each launch boots a fresh kernel (the §13.1 singleton-service +
// tray + multi-tty model is a follow-up); closing the window stops the 9P
// server (the Terminal app's close handler kills the session).

import { loadAppModule, appWindows } from "../../app-registry.js";
import { hideWindowGroup } from "../../window-actions.js";
import { openLinuxSession } from "../../linux/session.js";

export function create() {
  async function show() {
    const terminal = await loadAppModule("terminal");
    await terminal.openWith({
      sessionFactory: openLinuxSession,
      title: "Linux",
      app: "linux",
    });
  }

  function isVisible() {
    return appWindows("linux").some((w) => !w.classList.contains("minimized"));
  }

  function hide() {
    for (const w of appWindows("linux")) {
      if (!w.classList.contains("minimized")) hideWindowGroup(w);
    }
  }

  return { show, hide, isVisible };
}
