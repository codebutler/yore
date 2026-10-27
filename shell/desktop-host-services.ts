// The desktop's host services (sdk/gui/internal/host-services.ts): what its
// UI environment gives widgets — windows, floating dock panels, files,
// engine and PDF sessions, and a place to keep their state. The desktop's
// engines are its own (shell/engines.ts). Every other member looks up what
// the host has bound when it is CALLED, never when the set is attached: the
// file system (sdk/system/files.ts), the PDF engine (shell/bootstrap-pdf.ts,
// or the native host's) and the window system bind after the desktop
// environment is built.

import type { UiHostServices } from "../sdk/gui/internal/host-services.ts";
import { windowPresenter } from "../sdk/gui/internal/window-presenter.ts";
import { dockFloatHost } from "../sdk/gui/internal/dock-float-host.ts";
import { list, readURL } from "../sdk/system/files.ts";
import { pdfEngine, type PdfEngine } from "../sdk/platform/pdf.ts";
import { DESKTOP_ENGINES, DESKTOP_WEB_CONTENT } from "./engines.ts";
import { storageHost } from "../sdk/platform/storage-host.ts";

function presenter() {
  const current = windowPresenter();
  if (!current) throw new Error("there is no desktop to show the window on");
  return current;
}

function floatHost() {
  const current = dockFloatHost();
  if (!current) throw new Error("this desktop has no float host for dock panels");
  return current;
}

function boundPdfEngine(): PdfEngine | null {
  try {
    return pdfEngine();
  } catch {
    return null;
  }
}

/** The desktop's services, each a delegate to what is installed at call time. */
export function desktopHostServices(): UiHostServices {
  const services: UiHostServices = {
    windows: {
      present: (win, request) => presenter().present(win, request),
      titleMenu: (win, menu) => windowPresenter()?.titleMenu?.(win, menu),
    },
    dockFloat: {
      open: (request) => floatHost().open(request),
      close: (win) => floatHost().close(win),
    },
    // The bound file system; a reader treats a rejection (none bound, a file
    // that is gone) as nothing.
    files: {
      fileUrl: async (path) => (await readURL(path)) ?? null,
      listFolder: async (path) =>
        (await list(path)).map((entry) => ({ name: entry.name ?? "", type: entry.type })),
    },
    sessions: {
      engine: (kind) => DESKTOP_ENGINES.get(kind) ?? null,
      webContent: () => DESKTOP_WEB_CONTENT,
      pdf: () => boundPdfEngine(),
    },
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
