// The desktop's host services (sdk/gui/internal/host-services.ts): what its
// UI environment gives widgets — windows, floating dock panels, files (and
// files dropped from outside), engine and PDF sessions, and a place to keep
// their state. The host selects the available engines; this composition
// imports no engine implementations. Every other member looks up what
// the host has bound when it is CALLED, never when the set is attached: the
// file system (sdk/system/files.ts), the PDF engine (shell/bootstrap-pdf.ts,
// or the native host's) and the window system and its mounts
// (shell/desktop-runtime.ts) bind after the desktop environment is built,
// and go when the desktop runtime does — a window shown then has no desktop
// to go on, and says so.

import type {
  DockFloatHost,
  UiHostServices,
  SessionHost,
  WindowHost,
} from "../sdk/gui/internal/host-services.ts";
import { registerWebContentHost } from "../sdk/gui/web-content-host.ts";
import type { WebContentSessionFactory } from "../sdk/gui/internal/engine-sessions.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import { list, readURL } from "../sdk/system/files.ts";
import { mountBuiltWindow } from "../sdk/system/windows/mount.ts";
import { destroyWindowGroup, hideWindowGroup, showWindowGroup } from "../sdk/system/windows.ts";
import {
  closeWindowPresentation,
  hasWindowPresentation,
} from "../sdk/system/windows/internal/window-presentation-state.ts";
import { windowSystem } from "../sdk/gui/internal/window-system.ts";
import { windowDeparture } from "../sdk/system/windows/internal/window-departures.ts";
import { documentWindowConfig } from "../sdk/system/documents/internal/document-window-config.ts";
import { hasDesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-binding.ts";
import { pdfEngine, type PdfEngine } from "../sdk/platform/pdf.ts";
import { storageHost } from "../sdk/platform/storage-host.ts";

// Promise rejection handlers preserve the logger's opaque completion and receiver.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

/** Throws unless the desktop's window system is up to take a window. */
function requireDesktop(): void {
  if (!hasDesktopWindowSystem()) throw new Error("there is no desktop to show the window on");
}

/** Windows built in code (`Window.show()`) go on the desktop as windows of
 *  their owner's program (or the program that made them), mounted by the
 *  desktop's window mounts. */
const desktopWindows: WindowHost = {
  present(win, { owner, program, title, bodySize, position, sheet, modal, center, closeRequest }) {
    requireDesktop();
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
        // A dialog sheets onto its owner while the owner is on the desktop;
        // otherwise (still opening, or gone) it is a modal on the desktop.
        ...(sheet && owner && owner.lifecycle === "mounted" && !owner.isClosed()
          ? { sheet: owner }
          : sheet || modal
            ? { modal: true }
            : {}),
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
};

/** The desktop's float host (D2): sdk/system/windows/toolkit-app.ts's
 *  `floatDockPanel`, loaded with the first float. It can float while the
 *  desktop's window system is up. */
let floats: Pick<DockFloatHost, "open" | "close"> | null = null;
const desktopFloats: DockFloatHost = {
  available: () => hasDesktopWindowSystem(),
  async open(request) {
    requireDesktop();
    floats ??= (await import("../sdk/system/windows/toolkit-app.ts")).floatDockPanel;
    return floats.open(request);
  },
  close(win: Window) {
    // Only a float this host opened is closed, so the module is loaded.
    floats?.close(win);
  },
};

function boundPdfEngine(): PdfEngine | null {
  try {
    return pdfEngine();
  } catch {
    return null;
  }
}

/** The desktop's services, each a delegate to what is installed at call time. */
export function composeDesktopHostServices(
  engines: Pick<SessionHost, "engine"> & {
    webContent: (this: SessionHost) => WebContentSessionFactory | null;
  },
): UiHostServices {
  // Snapshot offered methods as the original object spread did, including
  // getter order. They still run against the composed session host.
  const { webContent, ...sessionEngines } = { ...engines };
  const sessions: SessionHost = {
    ...sessionEngines,
    pdf: () => boundPdfEngine(),
  };
  registerWebContentHost(sessions, () => webContent.call(sessions));
  const services: UiHostServices = {
    windows: desktopWindows,
    dockFloat: desktopFloats,
    // The bound file system; a reader treats a rejection (none bound, a file
    // that is gone) as nothing.
    files: {
      fileUrl: async (path) => await readURL(path),
      listFolder: async (path) =>
        (await list(path)).map((entry) => ({ name: entry.name ?? "", type: entry.type })),
    },
    // Files dropped from outside on a widget: imported to the Desktop by the
    // desktop's import session (loaded with the first drop).
    externalFiles: {
      import: async (files) =>
        (await import("./file-manager/external-drop.ts")).importOutsideDrop(files),
      reportError: (error) =>
        void import("./file-manager/external-drop.ts").then((drops) => {
          drops.reportOutsideDropError(error);
        }),
    },
    sessions,
    // The page's local storage, under the keys the widgets have always used.
    // Storage that is gone (or full) keeps nothing, as before.
    widgetState: {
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
    },
  };
  return services;
}
