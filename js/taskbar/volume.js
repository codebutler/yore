// Volume control tray icon. Registered at boot alongside the clock so
// the tray strip has a permanent system entry. Click → small slider
// flyout above the icon; right-click → Mute / Unmute. State lives in
// js/audio.js (already persisted to localStorage).

import { add as addTray, update as updateTray } from './tray.js';
import {
  getMasterVolume, setMasterVolume, isMuted, setMuted, onAudioChange,
} from '../audio.js';
import { openContextMenu } from '../context-menu.js';

let flyoutEl = null;

function iconClass() {
  return (isMuted() || getMasterVolume() === 0) ? 'px-volume-x' : 'px-volume';
}

function refreshIcon() {
  updateTray('volume', { icon: iconClass() });
}

function openFlyout(anchorEl) {
  closeFlyout();
  flyoutEl = document.createElement('div');
  flyoutEl.className = 'cb-volume-flyout';

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0'; slider.max = '100'; slider.step = '1';
  slider.value = String(Math.round(getMasterVolume() * 100));
  slider.className = 'cb-volume-slider';
  slider.addEventListener('input', () => {
    setMasterVolume(Number(slider.value) / 100);
    // Coming off mute when the user drags the slider — feels intuitive.
    if (isMuted() && Number(slider.value) > 0) setMuted(false);
  });
  flyoutEl.appendChild(slider);

  const muteBtn = document.createElement('button');
  muteBtn.className = 'cb-volume-mute';
  muteBtn.textContent = isMuted() ? 'Unmute' : 'Mute';
  muteBtn.addEventListener('click', () => {
    setMuted(!isMuted());
    muteBtn.textContent = isMuted() ? 'Unmute' : 'Mute';
  });
  flyoutEl.appendChild(muteBtn);

  document.body.appendChild(flyoutEl);

  // Position centered above the tray icon. getBoundingClientRect after
  // append so the size measurement reflects rendered content.
  const a = anchorEl.getBoundingClientRect();
  const f = flyoutEl.getBoundingClientRect();
  let left = a.left + a.width / 2 - f.width / 2;
  left = Math.max(8, Math.min(window.innerWidth - f.width - 8, left));
  const top = Math.max(8, a.top - f.height - 6);
  flyoutEl.style.left = left + 'px';
  flyoutEl.style.top  = top  + 'px';

  // Outside-click closes (deferred so the same pointerdown that opened
  // the flyout doesn't immediately dismiss it).
  setTimeout(() => {
    document.addEventListener('mousedown', onOutside, true);
  }, 0);
}

function closeFlyout() {
  document.removeEventListener('mousedown', onOutside, true);
  if (flyoutEl) { flyoutEl.remove(); flyoutEl = null; }
}

function onOutside(e) {
  if (!flyoutEl) return;
  if (flyoutEl.contains(e.target)) return;
  // A click on the tray icon itself toggles via the onClick handler;
  // skip the outside-click close so we don't immediately re-close.
  if (e.target.closest && e.target.closest('cb-tray-icon[data-id="volume"]')) return;
  closeFlyout();
}

export function initVolume() {
  addTray({
    id: 'volume',
    label: 'Volume',
    icon: iconClass(),
    onClick: (e) => {
      const icon = e.currentTarget;
      if (flyoutEl) closeFlyout();
      else openFlyout(icon);
    },
    onContextMenu: (e) => {
      closeFlyout();
      openContextMenu(e.clientX, e.clientY, [
        { label: isMuted() ? 'Unmute' : 'Mute', action: () => setMuted(!isMuted()) },
      ]);
    },
  });
  onAudioChange(refreshIcon);
}
