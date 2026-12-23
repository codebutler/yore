// The full desktop's background services. Restricted hosts choose a separate
// set without importing the implementations of unavailable capabilities.
import type { DesktopBackgroundServices } from "./background-service-lifetime.ts";

export const DESKTOP_BACKGROUND_SERVICES: DesktopBackgroundServices = [
  ["net-fs", () => import("../sdk/system/neighbors/internal/bootstrap.ts")],
  ["neighbor-thumbnails", () => import("../sdk/system/neighbors/internal/thumbnail-maker.ts")],
  ["neighbors-ui", () => import("./neighbors/ui.ts")],
  [
    "net-web",
    async () => {
      const [{ registerPageVmFactory }, { timedPageVm }, bootstrap] = await Promise.all([
        import("../sdk/system/web/render.ts"),
        import("../sdk/wren/page-vm.ts"),
        import("../sdk/system/web/internal/bootstrap.ts"),
      ]);
      registerPageVmFactory(timedPageVm());
      return bootstrap;
    },
  ],
  [
    "shell-server",
    async () => {
      const [{ registerSessionFactory }, { openShSession }, bootstrap] = await Promise.all([
        import("../sdk/system/shell-server/internal/sessions.ts"),
        import("../sdk/lib/sh/internal/ash/sh-session.ts"),
        import("../sdk/system/shell-server/internal/bootstrap.ts"),
      ]);
      registerSessionFactory(openShSession);
      return bootstrap;
    },
  ],
  ["remote-desktop", () => import("../sdk/net/remote-desktop-host.ts")],
  ["sharing-indicator", () => import("./tray/sharing.ts")],
  ["folder-sync", () => import("../sdk/system/sync/internal/bootstrap.ts")],
  ["folder-sync-tray", () => import("./tray/sync.ts")],
  [
    // The calendar's letters are drawn by the calendar service's own cards,
    // loaded with the first one Mail shows, whether or not Calendar runs.
    "calendar-cards",
    async () => {
      const [{ registerPreviewSource }, { CALENDAR_LETTER_KINDS }] = await Promise.all([
        import("../sdk/system/mail/internal/preview-sources.ts"),
        import("../sdk/lib/calendar/internal/letter-kinds.ts"),
      ]);
      let off: (() => void) | null = null;
      return {
        start: () => {
          off = registerPreviewSource(CALENDAR_LETTER_KINDS, async () => {
            const { registerCalendarCards } = await import("../sdk/lib/calendar/internal/cards.ts");
            await registerCalendarCards();
          });
          return Promise.resolve();
        },
        stop: () => {
          off?.();
          off = null;
        },
      };
    },
  ],
  // Mail and Calendar start this transport on demand. Register its cleanup
  // with the desktop without loading or starting the transport at boot.
  {
    name: "mail transport",
    stop: async () => {
      const module = await import("../sdk/system/mail/internal/net.ts");
      module.stop();
    },
  },
];
