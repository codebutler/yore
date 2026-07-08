// js/apps/terminal/desktop.js — the terminal's desktop handoff: the `desktop`
// dependency injected into the shared host-command registry
// (js/host-commands.js). `open` / `quit` go through the app registry (never a
// cross-app import); the `mount` / `umount` verbs go through the VFS mount
// services (iso-mount / host-mount) — the same code paths the Filer
// double-click and the icon menu's Eject use. v1 `open` handles app ids;
// path-opening is a follow-up.

import { openApp, quitApp, APPS } from "../../app-registry.js";
import { listMounts, isEjectable, stat } from "../../vfs/index.js";

export const desktop = {
  async open(target) {
    if (APPS[target]) return openApp(target);
    throw new Error(`${target}: not an app`);
  },
  async quit(target) {
    if (APPS[target]) return quitApp(target);
    throw new Error(`${target}: not running`);
  },

  // ── `mount` / `umount` handoffs ────────────────────────────────────
  // The mount services load lazily — a terminal session that never
  // touches volumes doesn't pull them in.

  async listMounts() {
    return listMounts().map((m) => ({ ...m, removable: isEjectable(m.path) }));
  },

  // Mount a disc image by absolute VFS path → the volume's mount path.
  async mountIso(absPath) {
    const entry = await stat(absPath);
    if (!entry) throw new Error(`${absPath}: no such file`);
    if (entry.type === "folder") throw new Error(`${absPath}: is a folder`);
    const { mountIso } = await import("../../vfs/iso-mount.js");
    return mountIso(entry);
  },

  // Pick a host folder (File System Access API) → the volume's mount
  // path, or null when the user cancels the picker.
  async mountHost() {
    const { supportsHostMounts, mountHostFolder } = await import("../../vfs/host-mount.js");
    if (!supportsHostMounts()) {
      throw new Error("this browser can't mount host folders (Chromium only)");
    }
    return mountHostFolder();
  },

  // Eject a removable volume (disc image or host folder) by mount path.
  async unmount(path) {
    const { ejectIso } = await import("../../vfs/iso-mount.js");
    if (ejectIso(path)) return true;
    const { ejectHostMount } = await import("../../vfs/host-mount.js");
    return ejectHostMount(path);
  },
};
