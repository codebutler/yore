// The host services every desktop composition shares
// (sdk/gui/internal/host-services.ts): windows built in code, the files a
// widget reads, and where widgets keep their state. The full desktop adds
// floats, outside drops and engine sessions
// (desktop-host-service-composition.ts); a standalone app
// (platforms/macos-app/runtime.ts) adds what its bindings fill (outside
// drops, floats) and engine sessions that say they are not available. Each member looks up what
// the host has bound when it is CALLED, never when the set is attached.

import type { FileHost, WindowHost, WidgetStateStore } from "../sdk/gui/internal/host-services.ts";
import { folder, list, readURL, type FolderName } from "../sdk/system/files.ts";
import { createMountedWindowHost } from "../sdk/system/windows/internal/mounted-window-host.ts";
import { hasDesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-binding.ts";
import { storageHost } from "../sdk/platform/storage-host.ts";

/** Throws unless the desktop's window system is up to take a window. */
export function requireDesktop(): void {
  if (!hasDesktopWindowSystem()) throw new Error("there is no desktop to show the window on");
}

const desktopBaseWindowHost = createMountedWindowHost({
  defaultApp: "system",
  beforePresent: requireDesktop,
  logPrefix: "[mountWindow]",
});

/** Windows built in code (`Window.show()`) go on the desktop as windows of
 *  their owner's program (or the program that made them), mounted by the
 *  desktop's window mounts. */
export const desktopWindowHost: WindowHost = {
  ...desktopBaseWindowHost,
  // The Customize Toolbar sheet (loaded with the first one opened).
  async customizeToolbar(win) {
    requireDesktop();
    await (
      await import("../sdk/system/windows/internal/toolbar-customize-sheet.ts")
    ).customizeToolbar(win);
  },
  // The per-app About dialog (loaded with the first one opened).
  async showAbout(win) {
    requireDesktop();
    await (await import("../sdk/system/windows/internal/about-sheet.ts")).showAbout(win);
  },
  // A single-line prompt sheet on `win` (loaded on first use).
  async prompt(win, request) {
    requireDesktop();
    return await (
      await import("../sdk/system/dialog.ts")
    ).promptDialog(request.message, {
      title: request.title,
      defaultValue: request.defaultValue,
      okLabel: request.okLabel,
      parent: win,
    });
  },
  linesTooLong(at) {
    void import("../sdk/system/windows/internal/lines-too-long.ts")
      .then(({ sayLinesTooLong }) => sayLinesTooLong(at))
      .catch((error: unknown) => {
        console.error("[text] message failed:", error);
      });
  },
};

/** The bound file system; a reader treats a rejection (none bound, a file
 *  that is gone) as nothing. */
export const boundFileHost: FileHost = {
  fileUrl: async (path) => await readURL(path),
  listFolder: async (path) =>
    (await list(path)).map((entry) => ({ name: entry.name ?? "", type: entry.type })),
  // A widget's named folder (FileList's default "documents"), as the bound
  // file system answers it; an unknown name fails there (EINVAL).
  folder: (name) => folder(name as FolderName),
};

/** The bound storage's local values, under the keys the widgets have always
 *  used. Storage that is gone (or full) keeps nothing, as before. */
export const storageWidgetState: WidgetStateStore = {
  read: (key) => {
    try {
      return storageHost().local.get(key);
    } catch {
      return null;
    }
  },
  write: (key, value) => {
    try {
      if (value === null) storageHost().local.delete(key);
      else storageHost().local.set(key, value);
    } catch {
      // Widget state is best-effort when storage is unavailable or full.
    }
  },
};
