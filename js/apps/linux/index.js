// js/apps/linux/index.js — the Linux app (ticket #74, V2, docs/linux.md §13.1).
//
// Launching it boots a real linux-wasm kernel ONCE and keeps it resident as a
// background service: a tray icon survives every window closing (booting the
// kernel is expensive), and each terminal window binds its own hvc console.
// Each launch / "New Terminal" opens another window on the SAME kernel;
// "Shut Down" stops the kernel and drops the app.
//
// Windows are the Terminal app's — reused via its published openWith({
// sessionFactory }) intent (reached through loadAppModule, never a cross-app
// import) — with one console of our singleton kernel as the session backend.
// The windows are app:"linux", so their lifecycle (and the shared kernel) is
// ours. Kernel boot + console multiplexing live in js/linux/kernel-service.js.

import {
  loadAppModule,
  appWindows,
  registerService,
  quitApp,
  openApp,
  APPS,
} from "../../app-registry.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { openMenu } from "../../menu.js";
import * as tray from "../../taskbar/tray.js";
import * as vfs from "../../vfs/index.js";
import { openEntry } from "../../file-opener.js";
import { copyText, getClipboardText } from "../../clipboard.js";
import { notify } from "../../notify.js";
import { createKernelService } from "../../linux/kernel-service.js";
import { HVC_CONSOLES } from "../../linux/boot.js";
import { alertDialog } from "../../dialog.js";

const TRAY_ID = "linux";

export function create() {
  // /Ctl desktop-control seams (ticket #74 §10): read generates, write acts.
  // `echo calc > /mnt/pc/Ctl/open` launches an app, `cat /mnt/pc/Ctl/clipboard`
  // reads pc's clipboard, `echo hi > /mnt/pc/Ctl/notify` posts a toast.
  const ctl = {
    openApp: (id) => openApp(id),
    openPath: async (p) => {
      // Inside Linux the file lives at /mnt/pc/…; map it back to the pc VFS path.
      const path = p.startsWith("/mnt/pc/") ? p.slice("/mnt/pc".length) : p === "/mnt/pc" ? "/" : p;
      const entry = await vfs.stat(path);
      if (entry) await openEntry(entry);
      else notify(`Can't open "${p}" — not found`, { title: "Linux" });
    },
    isAppId: (s) => Object.hasOwn(APPS, s),
    getClipboard: () => getClipboardText(),
    setClipboard: (s) => copyText(s),
    notify: (s) => notify(s, { title: "Linux" }),
  };
  const kernel = createKernelService({ ctl });

  // The tray icon's presence is what keeps this app — and the resident kernel —
  // alive after every window closes (registry keepsRunning()). Idempotent.
  function ensureTray() {
    tray.add({
      id: TRAY_ID,
      label: "Linux",
      icon: "px-terminal",
      onClick: openTrayMenu,
      onContextMenu: openTrayMenu,
    });
    registerService(TRAY_ID, { isActive: kernel.isBooted });
  }

  /** @param {MouseEvent} e */
  function openTrayMenu(e) {
    openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { header: "Linux kernel" },
        { label: "New Terminal", icon: "px-terminal", action: openTerminal },
        { separator: true },
        { label: "Shut Down Linux", icon: "px-power", action: () => quitApp(TRAY_ID) },
      ],
    });
  }

  // Open a new terminal window on the singleton kernel's next free console.
  function openTerminal() {
    ensureTray();
    // Once the kernel is up and every hvc console is in use, don't open a dead
    // window — tell the user to close one. (Before boot, console 0 is free.)
    if (kernel.isBooted() && !kernel.hasFreeConsole()) {
      alertDialog(`All ${HVC_CONSOLES} Linux terminals are open — close one first.`, {
        title: "Linux",
      });
      return Promise.resolve();
    }
    return loadAppModule("terminal").then((terminal) =>
      terminal.openWith({
        sessionFactory: () => kernel.openConsole(),
        title: "Linux",
        app: TRAY_ID,
      }),
    );
  }

  function isVisible() {
    return appWindows(TRAY_ID).some((w) => !w.classList.contains("minimized"));
  }

  // Launcher toggle: restore minimized windows if any, else open a fresh
  // terminal (relaunch = new window on the same kernel, §13.1).
  async function show() {
    const minimized = appWindows(TRAY_ID).filter((w) => w.classList.contains("minimized"));
    if (minimized.length) {
      for (const w of minimized) showWindowGroup(w);
    } else {
      await openTerminal();
    }
  }

  function hide() {
    for (const w of appWindows(TRAY_ID)) {
      if (!w.classList.contains("minimized")) hideWindowGroup(w);
    }
  }

  // Shut Down: quitApp → graceful per-window close → teardownApp → this onQuit,
  // then the registry sweeps the windows + tray icon. Stop the kernel (and its
  // 9P server) and drop the tray icon.
  function onQuit() {
    kernel.shutdown();
    tray.remove(TRAY_ID);
  }

  return { show, hide, isVisible, onQuit };
}
