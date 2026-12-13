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
import { mountBuiltWindow } from "../sdk/system/windows/mount.ts";
import { destroyWindowGroup, hideWindowGroup, showWindowGroup } from "../sdk/system/windows.ts";
import {
  closeWindowPresentation,
  hasWindowPresentation,
  setDialogDismiss,
} from "../sdk/system/windows/internal/window-presentation-state.ts";
import { resolveDialogMountPresentation } from "../sdk/system/windows/internal/sheet-reachability.ts";
import { windowSystem } from "../sdk/gui/internal/window-system.ts";
import { windowDeparture } from "../sdk/system/windows/internal/window-departures.ts";
import { documentWindowConfig } from "../sdk/system/documents/internal/document-window-config.ts";
import { hasDesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-binding.ts";
import { storageHost } from "../sdk/platform/storage-host.ts";

// Promise rejection handlers preserve the logger's opaque completion and receiver.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

/** Throws unless the desktop's window system is up to take a window. */
export function requireDesktop(): void {
  if (!hasDesktopWindowSystem()) throw new Error("there is no desktop to show the window on");
}

/** Windows built in code (`Window.show()`) go on the desktop as windows of
 *  their owner's program (or the program that made them), mounted by the
 *  desktop's window mounts. */
export const desktopWindowHost: WindowHost = {
  present(win, { owner, program, title, bodySize, position, sheet, modal, center, closeRequest }) {
    requireDesktop();
    if (sheet || modal) {
      setDialogDismiss(win, () => {
        windowSystem(win).pressCloseBox();
      });
    }
    // Settles once it is mounted, or has failed to be: until then the window
    // is opening on the desktop (window-presenter.ts).
    return mountBuiltWindow(
      {
        app: owner?.app() ?? program?.app ?? "system",
        title: win.name(),
        label: title,
        ...(bodySize
          ? { contentWidth: bodySize.width, contentHeight: bodySize.height }
          : { width: 600, height: 420 }),
        // A dialog sheets onto its owner while the owner is reachable on the
        // desktop; otherwise (minimized, hidden, another workspace, mobile,
        // still opening, or gone) it is a modal on the desktop.
        ...resolveDialogMountPresentation({ sheet, modal, owner }),
        ...(position ? { position } : center ? { center: true } : {}),
        ...(closeRequest
          ? {
              onClose: () => {
                closeRequest();
              },
            }
          : {}),
        ...documentWindowConfig(win),
      },
      win,
    ).then(
      // Its frame was made before it knew its title (and the title may
      // have changed while it was being mounted).
      () => void win.title(win.getTitle()),
      (error: unknown) =>
        console.warn("[mountWindow] a window built in code failed to show:", error),
    );
  },
  show(win) {
    showWindowGroup(win);
  },
  hide(win) {
    // Put away, not closed: no unsaved-changes question.
    hideWindowGroup(win, { skipDirtyCheck: true });
  },
  close(win) {
    // A sheet or modal leaves through its presentation, which disposes it;
    // any other window through the close the window system animates.
    if (hasWindowPresentation(win))
      void closeWindowPresentation(win).catch(() => {
        win.dispose();
      });
    else {
      destroyWindowGroup(win);
      // It declined (mid-animation, or no longer registered): a window a
      // program closed still goes.
      if (
        win.lifecycle === "mounted" &&
        !windowSystem(win).frameState().closed &&
        !windowDeparture(win)
      )
        win.dispose();
    }
  },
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
