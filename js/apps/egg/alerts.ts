// System-tray attention + tab-title decoration. Sits on top of state
// changes from sim.js and gives the user signals when their pet wants
// attention while the Egg window is closed/minimized or the tab
// is unfocused.
//
// Three surfaces:
//   1. tray icon attention dot — pulses in the taskbar tray. Reflects
//      state.attention && !windowVisible.
//   2. document.title — prepended "(!) " while document.hidden.
//   3. periodic beep — every BEEP_INTERVAL_MS while attention is set
//      AND the tab is visible (background tabs are quiet — the title
//      prefix carries the signal there).

import { subscribe, getState } from "./state.ts";
import { beep } from "./sounds.ts";
import { update as updateTray } from "../../taskbar/tray.ts";
import { WINDOW_SEL } from "../../window-manager/window-el.ts";

const TITLE_PREFIX = "(!) ";
const BEEP_INTERVAL_MS = 45_000;

let started = false;
let originalTitle: string | null = null;
let beepInterval: number | null = null;
let unsubState: (() => void) | null = null;

export function startAlerts() {
  if (started) return;
  started = true;
  originalTitle = document.title;

  unsubState = subscribe(applyAlerts);
  document.addEventListener("visibilitychange", applyAlerts);
  applyAlerts();
}

export function stopAlerts() {
  if (!started) return;
  started = false;
  if (unsubState) {
    unsubState();
    unsubState = null;
  }
  document.removeEventListener("visibilitychange", applyAlerts);
  if (beepInterval != null) {
    clearInterval(beepInterval);
    beepInterval = null;
  }
  // Restore the tab title if we left a (!) prefix behind.
  if (document.title.startsWith(TITLE_PREFIX)) {
    document.title = document.title.slice(TITLE_PREFIX.length);
  }
}

function applyAlerts() {
  const s = getState();
  const attention = !!(s && s.attention);

  // 1. Tray icon attention pulse — only when the window is not visible.
  const eggWin = document.querySelector(`${WINDOW_SEL}[name="Egg"]`) as HTMLElement;
  const windowVisible = eggWin && !eggWin.classList.contains("minimized") && !eggWin.dataset.closed;
  updateTray("egg", { attention: attention && !windowVisible });

  // 2. Tab title — only when the tab is hidden.
  if (originalTitle == null) originalTitle = document.title.replace(TITLE_PREFIX, "");
  const wantPrefix = attention && document.hidden;
  const current = document.title;
  const hasPrefix = current.startsWith(TITLE_PREFIX);
  if (wantPrefix && !hasPrefix) document.title = TITLE_PREFIX + current;
  else if (!wantPrefix && hasPrefix) document.title = current.slice(TITLE_PREFIX.length);

  // 3. Periodic beep while attention wanted + tab visible.
  if (attention && !document.hidden) {
    if (beepInterval == null) {
      beepInterval = setInterval(() => beep(), BEEP_INTERVAL_MS);
    }
  } else if (beepInterval != null) {
    clearInterval(beepInterval);
    beepInterval = null;
  }
}
