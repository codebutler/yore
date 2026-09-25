// System-tray attention + tab-title decoration. Sits on top of state
// changes from sim.js and gives the user signals when their pet wants
// attention while the Egg window is closed/minimized or the tab
// is unfocused.
//
// Three surfaces:
//   1. tray icon attention dot — pulses in the taskbar tray. Reflects
//      state.attention && !windowVisible.
//   2. tab title — prepended "(!) " while tab is hidden.
//   3. periodic beep — every BEEP_INTERVAL_MS while attention is set
//      AND the tab is visible (background tabs are quiet — the title
//      prefix carries the signal there).

import { subscribe, getState } from "./state.ts";
import { beep } from "./sounds.ts";
import { update as updateTray } from "../../../sdk/system/tray.ts";
import { isAppWindowVisible } from "../../../sdk/system/apps.ts";
import {
  getTabTitle,
  setTabTitle,
  isTabHidden,
  onTabVisibilityChange,
} from "../../../sdk/platform/tab.ts";

const TITLE_PREFIX = "(!) ";
const BEEP_INTERVAL_MS = 45_000;

let started = false;
let originalTitle: string | null = null;
let beepInterval: number | null = null;
let unsubState: (() => void) | null = null;
let unsubVisibility: (() => void) | null = null;

export function startAlerts() {
  if (started) return;
  started = true;
  originalTitle = getTabTitle();

  unsubState = subscribe(applyAlerts);
  unsubVisibility = onTabVisibilityChange(applyAlerts);
  applyAlerts();
}

export function stopAlerts() {
  if (!started) return;
  started = false;
  if (unsubState) {
    unsubState();
    unsubState = null;
  }
  if (unsubVisibility) {
    unsubVisibility();
    unsubVisibility = null;
  }
  if (beepInterval != null) {
    clearInterval(beepInterval);
    beepInterval = null;
  }
  // Restore the tab title if we left a (!) prefix behind.
  const currentTitle = getTabTitle();
  if (currentTitle.startsWith(TITLE_PREFIX)) {
    setTabTitle(currentTitle.slice(TITLE_PREFIX.length));
  }
}

function applyAlerts() {
  const s = getState();
  const attention = !!(s && s.attention);

  // 1. Tray icon attention pulse — only when the window is not visible.
  const windowVisible = isAppWindowVisible("egg");
  updateTray("egg", { attention: attention && !windowVisible });

  // 2. Tab title — only when the tab is hidden.
  if (originalTitle == null) originalTitle = getTabTitle().replace(TITLE_PREFIX, "");
  const tabHidden = isTabHidden();
  const wantPrefix = attention && tabHidden;
  const current = getTabTitle();
  const hasPrefix = current.startsWith(TITLE_PREFIX);
  if (wantPrefix && !hasPrefix) setTabTitle(TITLE_PREFIX + current);
  else if (!wantPrefix && hasPrefix) setTabTitle(current.slice(TITLE_PREFIX.length));

  // 3. Periodic beep while attention wanted + tab visible.
  if (attention && !tabHidden) {
    if (beepInterval == null) {
      beepInterval = setInterval(() => beep(), BEEP_INTERVAL_MS);
    }
  } else if (beepInterval != null) {
    clearInterval(beepInterval);
    beepInterval = null;
  }
}
