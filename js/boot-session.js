// Boot session: the full-screen curtain shown during boot, plus the
// mobile-resolution warning and the Win2000-style login panel rendered
// on it. The curtain covers (and disables) the desktop until the user
// proceeds. This is system chrome, not an app — module-level state for
// the live curtain is intentional (the no-module-state rule is for apps).

import { isMobile } from './mobile.js';
import { loadOrCreate, setScreenName, current } from './identity.js';
import { pushHandler } from './keyboard.js';

const MOBILE_WARN_KEY = 'cb.boot.mobileWarningDismissed';

let bootCurtain = null;

// Synchronously mount the opaque boot curtain. Called at the very top of
// the bootstrap so the desktop builds behind it with no flash.
export function mountBootCurtain() {
  bootCurtain = document.createElement('div');
  bootCurtain.className = 'boot-curtain visible';
  document.body.appendChild(bootCurtain);
  return bootCurtain;
}

function removeCurtain(c) {
  c.classList.add('closing');
  setTimeout(() => c.remove(), 220);
}

// Boot sequence: mobile warning (if applicable) → first-run login (if no
// name yet) → lift the curtain to reveal the desktop.
export async function runBootSession() {
  const c = bootCurtain || mountBootCurtain();
  // (gates added in later tasks)
  removeCurtain(c);
  bootCurtain = null;
}
