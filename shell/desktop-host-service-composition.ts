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
} from "../sdk/gui/internal/host-services.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import { hasDesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-binding.ts";
import { pdfEngine, type PdfEngine } from "../sdk/platform/pdf.ts";
import {
  boundFileHost,
  desktopWindowHost,
  requireDesktop,
  storageWidgetState,
} from "./core-host-services.ts";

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
  engines: Pick<SessionHost, "engine" | "webContent">,
): UiHostServices {
  const services: UiHostServices = {
    windows: desktopWindowHost,
    dockFloat: desktopFloats,
    files: boundFileHost,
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
    sessions: {
      ...engines,
      pdf: () => boundPdfEngine(),
    },
    widgetState: storageWidgetState,
  };
  return services;
}
