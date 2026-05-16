// Dock badge + tab-title decoration. Sits on top of state changes from
// sim.js and gives the user signals when their pet wants attention while
// the Tamagotchi window is closed/minimized or the tab is unfocused.
//
// Three surfaces:
//   1. cb-dock-icon[attention]  — pulsing dot in the icon corner (CSS in
//      cb-tamagotchi.css). Toggled here based on state.attention + window
//      visibility.
//   2. document.title           — prepended "(!) " while document.hidden.
//   3. periodic beep            — every BEEP_INTERVAL_MS while attention
//      is set AND the tab is visible (background tabs are quiet — that's
//      what the title prefix is for).

import { subscribe, getState } from './state.js';
import { beep } from './sounds.js';

const TITLE_PREFIX = '(!) ';
const BEEP_INTERVAL_MS = 45_000;

let started = false;
let originalTitle = null;
let beepInterval = null;

export function startAlerts() {
  if (started) return;
  started = true;
  originalTitle = document.title;

  // Re-evaluate on any state change.
  subscribe(applyAlerts);
  // Also when the tab visibility flips — flipping back to the tab should
  // immediately strip the title prefix.
  document.addEventListener('visibilitychange', applyAlerts);
  applyAlerts();
}

function applyAlerts() {
  const s = getState();
  const attention = !!(s && s.attention);

  // 1. Dock icon pulse — only when the Tamagotchi window is not visible
  //    (closed or minimized). Dock element is added by initDock(); if
  //    it isn't built yet we silently skip.
  const dockIcon = document.querySelector('cb-dock-icon[data-target="dock-tamagotchi"]');
  const tamaWin = document.querySelector('cb-window[title="Tamagotchi"]');
  const windowVisible = tamaWin && !tamaWin.classList.contains('minimized');
  if (dockIcon) {
    if (attention && !windowVisible) dockIcon.setAttribute('attention', '');
    else dockIcon.removeAttribute('attention');
  }

  // 2. Tab title — only when the tab is hidden.
  if (originalTitle == null) originalTitle = document.title.replace(TITLE_PREFIX, '');
  const wantPrefix = attention && document.hidden;
  const current = document.title;
  const hasPrefix = current.startsWith(TITLE_PREFIX);
  if (wantPrefix && !hasPrefix) document.title = TITLE_PREFIX + current;
  else if (!wantPrefix && hasPrefix) document.title = current.slice(TITLE_PREFIX.length);

  // 3. Periodic beep while attention is wanted and tab is visible.
  if (attention && !document.hidden) {
    if (beepInterval == null) {
      beepInterval = setInterval(() => beep(), BEEP_INTERVAL_MS);
      // Don't beep immediately on entry — the state change itself was the
      // signal. Wait one cycle so we don't bleep every redraw.
    }
  } else if (beepInterval != null) {
    clearInterval(beepInterval);
    beepInterval = null;
  }
}
