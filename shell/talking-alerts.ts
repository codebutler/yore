// YoreOS's Talking Alerts announcer: the speech service's alert announcer
// (sdk/system/speech/internal/alerts.ts), loaded on the first alert that has
// something to say. YoreOS's host adapters bind it (shell/bootstrap-host.ts,
// scripts/native/desktop.ts); a standalone app binds its own `unavailable()`.
import type { AlertAnnouncer } from "../sdk/system/dialog/internal/alert-announcer.ts";

export const speechAlertAnnouncer: AlertAnnouncer = (message, until, signal) => {
  import("../sdk/system/speech/internal/alerts.ts")
    .then((alerts) => alerts.announceAlert(message, until, signal))
    .catch((error: unknown) => {
      console.error("[talking-alerts] could not announce the alert:", error);
    });
};
