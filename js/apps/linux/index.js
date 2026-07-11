// js/apps/linux/index.js — the Linux app (ticket #74, V2, docs/linux.md §13.1).
//
// The app IS the kernel service: launching it (or first use of the Terminal
// app's "Linux" shell) boots a real linux-wasm kernel ONCE and keeps it
// resident — a tray icon survives every window closing (booting is expensive)
// and is what keeps the registry record alive. "Shut Down" stops the kernel.
//
// It owns NO windows. Terminal windows are the Terminal app's (app:"terminal");
// its "Linux" session provider reaches this app's published openConsole()
// intent via loadAppModule — the network-service pattern (ensureOnline-style
// auto-connect): first use boots the kernel on demand, later uses share it.
// Kernel boot + console multiplexing live in js/linux/kernel-service.js.

import { loadAppModule, registerService, quitApp, openApp, APPS } from "../../app-registry.js";
import { openMenu } from "../../menu.js";
import * as tray from "../../taskbar/tray.js";
import * as vfs from "../../vfs/index.js";
import { openEntry } from "../../file-opener.js";
import { copyText, getClipboardText } from "../../clipboard.js";
import { notify, notifyProgress } from "../../notify.js";
import { createKernelService } from "../../linux/kernel-service.js";
import { HVC_CONSOLES } from "../../../vendor/linux-wasm/runtime/index.js";

const TRAY_ID = "linux";

export function create() {
  // /Ctl desktop-control seams (ticket #74 §10): read generates, write acts.
  // The guest drives these over AF_VSOCK via the `pcctl` agent: `pcctl open calc`
  // launches an app, `pcctl clipget` reads pc's clipboard, `pcctl notify hi`
  // posts a toast (see js/guest-ctl).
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

  // Tool-loading indicator (#141): the first exec of a big tool (nix.wasm ~16MB,
  // clang.wasm ~57MB) downloads + compiles it (tens of seconds); after that it's
  // cached and instant. Surface that one-time wait on the tray icon (live label +
  // attention pulse) plus a start/ready toast, so it doesn't look frozen. Cached
  // execs produce no activity, so the indicator only shows on a genuine load.
  const fmtMB = (n) => (n / 1048576).toFixed(1) + " MB";
  /** @type {{ tool: string, handle: ReturnType<typeof notifyProgress> } | null} */
  let load = null;
  kernel.onActivity((a) => {
    if (!a) {
      if (tray.has(TRAY_ID)) tray.update(TRAY_ID, { label: "Linux", attention: false });
      if (load) {
        load.handle.done(`${load.tool} ready`);
        load = null;
      }
      return;
    }
    // Only surface sizable loads (a few hundred KB of cc-sysroot isn't worth it);
    // unknown size (no content-length) still shows as an indeterminate bar.
    if (a.total && a.total < 2 * 1048576) return;
    const text =
      a.phase === "preparing"
        ? `Preparing ${a.tool}…`
        : a.total
          ? `Loading ${a.tool}…  ${fmtMB(a.loaded)} / ${fmtMB(a.total)}`
          : `Loading ${a.tool}…`;
    if (tray.has(TRAY_ID)) tray.update(TRAY_ID, { label: text, attention: true });
    if (!load || load.tool !== a.tool) {
      if (load) load.handle.dismiss();
      load = { tool: a.tool, handle: notifyProgress(text, { title: "Linux" }) };
    }
    // Download → a real bar; preparing/unknown-size → indeterminate (omit value).
    load.handle.update({
      text,
      value: a.phase === "download" && a.total ? a.loaded : undefined,
      max: a.total || undefined,
    });
  });

  // The tray icon's presence is what keeps this app — and the resident kernel —
  // alive (registry keepsRunning()); there are no windows to keep it. Idempotent.
  function ensureTray() {
    tray.add({
      id: TRAY_ID,
      label: "Linux",
      icon: "px-linux",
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
        { label: "New Terminal", action: openTerminal },
        // Guest app launcher: the image carries the guest profile's .desktop
        // entries (parsed by ensureLinuxImage → kernel.getApplications). Lazy
        // submenu — rebuilt on every open, so it fills in the moment the first
        // boot captures the list. Each entry routes through launchGuestApp
        // (boots on demand, starts the Wayland proxy, maps the window).
        {
          label: "Applications",
          items: async () => {
            const apps = kernel.getApplications();
            if (!apps.length) {
              return [
                {
                  label: kernel.isBooted()
                    ? "No applications in this image"
                    : "Start Linux to load applications",
                  disabled: true,
                },
              ];
            }
            return apps.map((a) => ({ label: a.name, action: () => launchGuestApp(a.cmd) }));
          },
        },
        { separator: true },
        { label: "Shut Down Linux", action: () => quitApp(TRAY_ID) },
      ],
    });
  }

  // Published intent: bind the next free hvc console as a TerminalSession,
  // booting the kernel on first use. The Terminal app's "Linux" shell provider
  // calls this via loadAppModule("linux") — never a cross-app import. Throws
  // when every console is in use (the tab renders the error).
  function openConsole() {
    ensureTray();
    if (kernel.isBooted() && !kernel.hasFreeConsole()) {
      throw new Error(`all ${HVC_CONSOLES} Linux consoles are in use — close one first`);
    }
    return kernel.openConsole();
  }

  // Open a Terminal window whose first tab runs the Linux shell. Terminal owns
  // the window (app:"terminal") — launcher/tray entry points are just this.
  function openTerminal() {
    return loadAppModule("terminal").then((terminal) => terminal.openWith({ shell: "linux" }));
  }

  // Published intent (Phase 4a): launch a guest Wayland GUI app. Boots the kernel
  // on demand, auto-starts waylandproxyd (idempotent) + loads Greenfield, then
  // runs the client in the guest — its toplevels surface as cb-windows that the
  // host compositor maps. The tray "Wayland Eyes" item and any future launcher
  // entry route here; surfaces a toast on failure (boot/compositor errors).
  async function launchGuestApp(cmd) {
    ensureTray();
    try {
      await kernel.launchGuestApp(cmd);
    } catch (e) {
      console.error("[linux] launchGuestApp failed", e);
      notify(`Couldn't launch "${cmd}" — ${e?.message || e}`, { title: "Linux" });
    }
  }

  // No windows of our own: every launch opens a fresh Linux-shell terminal
  // (matching Terminal's own new-window-per-launch behavior).
  const isVisible = () => false;
  async function show() {
    await openTerminal();
  }
  function hide() {}

  // Shut Down: quitApp → this onQuit → registry sweeps the tray icon record.
  // kernel.shutdown() hangs up any tabs still attached (they're Terminal's
  // windows — they stay open showing "[Linux has shut down]").
  function onQuit() {
    kernel.shutdown();
    tray.remove(TRAY_ID);
  }

  return { show, hide, isVisible, onQuit, openConsole, launchGuestApp };
}
