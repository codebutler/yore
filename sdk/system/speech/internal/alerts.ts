// Talking Alerts — the Speech control panel's alert announcer (modeled on
// the classic Mac OS one): when enabled, alert dialogs are announced by
// speaking a phrase and/or the alert text, after an optional delay.
//
// alertDialog (sdk/system/dialog.ts) asks the host's announcer while Talking
// Alerts are on; YoreOS's (shell/talking-alerts.ts) calls announceAlert, which
// reads its own prefs and no-ops when disabled. One module-level voice —
// alerts are a system-wide stream, not per-app state (the same service-registry carve-out as
// Mail's preview renderers), and only one alert announcement plays at a
// time (a new alert supersedes the previous announcement).

import { createVoice, preferredRate, preferredVoice } from "../../speech.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { TALKING_ALERTS_KEY as PREFS_KEY } from "../../dialog/internal/alert-announcer.ts";

// The classic phrase list; "random" picks one per alert.
export const ALERT_PHRASES = ["Alert!", "Attention!", "Excuse me!", "Pardon me!"];

/** How alert dialogs are announced aloud (Settings ▸ Speech ▸ Alerts). */
export interface AlertPrefs {
  /** Whether a phrase is spoken ("Alert!") before the alert. */
  phraseOn: boolean;
  /** The phrase: "random" or one of `alertPhrases()`. */
  phrase: string;
  /** Whether the alert's own text is spoken. */
  textOn: boolean;
  /** Seconds to wait after the alert opens before speaking (none if it is closed by then). */
  delaySeconds: number;
}

/** Part of the alert settings to change; what it leaves out stays. */
export interface AlertPrefsPatch {
  readonly phraseOn?: boolean;
  readonly phrase?: string;
  readonly textOn?: boolean;
  readonly delaySeconds?: number;
}

/** The phrases an alert may begin with ("random" picks one each time). */
export function alertPhrases(): string[] {
  return [...ALERT_PHRASES];
}

export const DEFAULT_ALERT_PREFS: Readonly<AlertPrefs> = Object.freeze({
  phraseOn: false,
  phrase: "random",
  textOn: false,
  delaySeconds: 0,
});

/** How alert dialogs are announced aloud now. */
export function alertPrefs(): AlertPrefs {
  try {
    const raw = readLocalStorage(PREFS_KEY);
    if (raw) {
      const saved: unknown = JSON.parse(raw);
      if (isAlertPrefsPatch(saved)) return { ...DEFAULT_ALERT_PREFS, ...saved };
    }
  } catch {}
  return { ...DEFAULT_ALERT_PREFS };
}

/** Validate persisted preferences before treating them as a settings record. */
export function isAlertPrefsPatch(value: unknown): value is AlertPrefsPatch {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (!("phraseOn" in value) || typeof value.phraseOn === "boolean") &&
    (!("textOn" in value) || typeof value.textOn === "boolean") &&
    (!("phrase" in value) || typeof value.phrase === "string") &&
    (!("delaySeconds" in value) || typeof value.delaySeconds === "number")
  );
}

/** Changes how alert dialogs are announced (remembered); it answers the settings now. */
export function setAlertPrefs(patch: AlertPrefsPatch): AlertPrefs {
  const next = { ...alertPrefs(), ...patch };
  try {
    writeLocalStorage(PREFS_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

// Same shape createVoice() (./index.ts) returns — the alert announcer holds
// one lazily-created voice instance, same as any app-level caller.
let voice: ReturnType<typeof createVoice> | null = null;
let delayTimer: ReturnType<typeof setTimeout> | null = null;
let announceToken = 0;

function pickPhrase(prefs: { phrase: string }) {
  if (prefs.phrase !== "random" && ALERT_PHRASES.includes(prefs.phrase)) return prefs.phrase;
  return ALERT_PHRASES[Math.floor(Math.random() * ALERT_PHRASES.length)];
}

export function stopAnnouncement() {
  announceToken++;
  if (delayTimer) {
    clearTimeout(delayTimer);
    delayTimer = null;
  }
  voice?.stop();
}

// Announce `message` per the Talking Alerts prefs. `until` (a promise —
// the dialog's own) cancels the announcement when it settles, so a
// dismissed alert stops talking mid-sentence instead of finishing.
// Returns true when an announcement was scheduled (false = disabled/no-op).
export function announceAlert(
  message: string,
  until: Promise<unknown> | null | undefined,
  signal?: AbortSignal,
) {
  const prefs = alertPrefs();
  if (!prefs.phraseOn && !prefs.textOn) return false;
  const parts = [];
  if (prefs.phraseOn) parts.push(pickPhrase(prefs));
  if (prefs.textOn && message) parts.push(message);
  const text = parts.join(" ").trim();
  if (!text) return false;

  stopAnnouncement();
  const token = announceToken;
  const speakNow = () => {
    delayTimer = null;
    if (token !== announceToken) return;
    if (!voice) voice = createVoice();
    voice.voice = preferredVoice();
    voice.rate = preferredRate();
    voice.speak(text).catch(() => {});
  };
  const delayMs = Math.max(0, prefs.delaySeconds || 0) * 1000;
  if (delayMs > 0) delayTimer = setTimeout(speakNow, delayMs);
  else speakNow();

  const stop = () => {
    if (token === announceToken) stopAnnouncement();
  };
  // Observe both outcomes without creating an unhandled rejected finally branch.
  void until?.then(stop, stop);
  // A withdrawn alert never settles `until`: its owner's end stops the voice.
  signal?.addEventListener("abort", stop, { once: true });
  return true;
}
