// Talking Alerts' seam: who speaks an alert dialog aloud. `alertDialog`
// (../../dialog.ts) asks only while the Speech settings have Talking Alerts
// on, so an alert costs nothing when they are off. YoreOS's host adapters
// bind the speech announcer (shell/talking-alerts.ts, a lazy import of the
// speech service); the macOS app binds it to `unavailable()`, so its graph
// carries no speech, and an alert with Talking Alerts on says why it is
// silent. This module imports nothing from the speech service.
import { systemPreference } from "../../../platform/system-preferences.ts";
import { readLocalStorage } from "../../../platform/storage.ts";

/** Where Settings ▸ Speech ▸ Alerts keeps its choices (its own module,
 *  sdk/system/speech/internal/alerts.ts, reads and writes the whole record). */
export const TALKING_ALERTS_KEY = systemPreference("yore.tts.alerts");

/** Speaks `message` for an open alert; stops when `until` settles or
 *  `signal` aborts. */
export type AlertAnnouncer = (
  message: string,
  until: Promise<unknown>,
  signal: AbortSignal | undefined,
) => void;

let bound: AlertAnnouncer | null = null;
/** Whether this session has already said why alerts are silent. */
let reported = false;

/** Binds the announcer; the returned function releases it. */
export function bindAlertAnnouncer(announcer: AlertAnnouncer): () => void {
  if (bound) throw new Error("Alert announcer already bound");
  bound = announcer;
  reported = false;
  return () => {
    if (bound === announcer) bound = null;
  };
}

/** Whether Talking Alerts would say anything (a phrase or the text). */
export function talkingAlertsEnabled(): boolean {
  const raw = readLocalStorage(TALKING_ALERTS_KEY);
  if (!raw) return false;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    // A damaged record reads as the defaults (off), as the speech module's
    // own alertPrefs() reads it.
    return false;
  }
  return (
    saved !== null &&
    typeof saved === "object" &&
    (("phraseOn" in saved && saved.phraseOn === true) ||
      ("textOn" in saved && saved.textOn === true))
  );
}

/** Announces an alert through the bound announcer, while Talking Alerts are
 *  on; throws when they are on and nothing is bound. */
export function announceAlert(
  message: string,
  until: Promise<unknown>,
  signal: AbortSignal | undefined,
): void {
  if (!talkingAlertsEnabled()) return;
  if (!bound) throw new Error("Talking Alerts is not bound");
  bound(message, until, signal);
}

/** Says once per session (until an announcer is next bound) why an alert
 *  was not announced, so a host with none does not log every alert. */
export function reportAnnouncementFailure(error: unknown): void {
  if (reported) return;
  reported = true;
  console.error("[dialog] Talking Alerts:", error);
}
