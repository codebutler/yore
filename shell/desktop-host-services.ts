// The desktop's host services (sdk/gui/internal/host-services.ts): what its
// UI environment gives widgets — windows, floating dock panels, files,
// engine and PDF sessions, and a place to keep their state. Each member looks
// up what the desktop has installed when it is CALLED, never when the set is
// attached: the engines (shell/engines.ts), the PDF engine
// (shell/bootstrap-pdf.ts) and the file system register after the desktop
// environment is built.

import type { UiHostServices } from "../sdk/gui/internal/host-services.ts";
import { windowPresenter } from "../sdk/gui/internal/window-presenter.ts";
import { dockFloatHost } from "../sdk/gui/internal/dock-float-host.ts";
import { fileUrl, listFolder } from "../sdk/gui/internal/file-source.ts";
import {
  engineSessionFactory,
  webContentSessionFactory,
} from "../sdk/gui/internal/engine-sessions.ts";
import { pdfEngine, type PdfEngine } from "../sdk/platform/pdf.ts";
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
  return Object.freeze({
    windows: Object.freeze({
      present: (win, request) => presenter().present(win, request),
      titleMenu: (win, menu) => windowPresenter()?.titleMenu?.(win, menu),
    }),
    dockFloat: Object.freeze({
      open: (request) => floatHost().open(request),
      close: (win) => floatHost().close(win),
    }),
    files: Object.freeze({
      fileUrl: (path) => fileUrl(path),
      listFolder: (path) => listFolder(path),
    }),
    sessions: Object.freeze({
      engine: (kind) => engineSessionFactory(kind) ?? null,
      webContent: () => webContentSessionFactory(),
      pdf: () => boundPdfEngine(),
    }),
    // The page's local storage, under the keys the widgets have always used.
    // Storage that is gone (or full) keeps nothing, as before.
    widgetState: Object.freeze({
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
    }),
  } satisfies UiHostServices);
}
