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

import type { UiHostServices, SessionHost } from "../sdk/gui/internal/host-services.ts";
import { pdfEngine, type PdfEngine } from "../sdk/platform/pdf.ts";
import { boundFileHost, desktopWindowHost, storageWidgetState } from "./core-host-services.ts";
import { dockFloatHost } from "./dock-float-host.ts";
import { registerPreviewSource } from "../sdk/system/mail/internal/preview-sources.ts";
import { CALENDAR_LETTER_KINDS } from "../sdk/lib/calendar/internal/letter-kinds.ts";

const desktopFloats = dockFloatHost();

// The calendar's letters are drawn by the calendar service's own cards,
// loaded with the first one Mail shows.
registerPreviewSource(CALENDAR_LETTER_KINDS, async () =>
  (await import("../sdk/lib/calendar/internal/cards.ts")).registerCalendarCards(),
);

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
    // A Preview's cards: the mail service reads the letter itself, checks
    // its proof and draws it with its kind's registered card (Calendar's
    // invites, Atlas's directions), loaded with the first one.
    previews: {
      mount: async (slot, letter) =>
        (await import("../sdk/system/mail/previews.ts")).mountLetterPreview(slot, letter),
    },
  };
  return services;
}
