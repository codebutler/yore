// System-tray attention + tab-title decoration. Sits on top of state
// changes from sim.js and gives the user signals when their pet wants
// attention while the Tamagotchi window is closed/minimized or the tab
// is unfocused.
//
// Three surfaces:
//   1. tray icon attention dot — pulses in the taskbar tray. Reflects
//      state.attention && !windowVisible.
//   2. document.title — prepended "(!) " while document.hidden.
//   3. periodic beep — every BEEP_INTERVAL_MS while attention is set
//      AND the tab is visible (background tabs are quiet — the title
//      prefix carries the signal there).

import { subscribe, getState } from './state.js';
import { beep } from './sounds.js';
import { update as updateTray } from '../../taskbar/tray.js';

const TITLE_PREFIX = '(!) ';
const BEEP_INTERVAL_MS = 45_000;

let started = false;
let originalTitle = null;
let beepInterval = null;

export function startAlerts() {
  if (started) return;
  started = true;
  originalTitle = document.title;

  subscribe(applyAlerts);
  document.addEventListener('visibilitychange', applyAlerts);
  applyAlerts();
}

function applyAlerts() {
  const s = getState();
  const attention = !!(s && s.attention);

  // 1. Tray icon attention pulse — only when the window is not visible.
  const tamaWin = document.querySelector('cb-window[title="Tamagotchi"]');
  const windowVisible = tamaWin && !tamaWin.classList.contains('minimized') && !tamaWin.dataset.closed;
  updateTray('tamagotchi', { attention: attention && !windowVisible });

  // 2. Tab title — only when the tab is hidden.
  if (originalTitle == null) originalTitle = document.title.replace(TITLE_PREFIX, '');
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
