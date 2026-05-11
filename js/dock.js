// Dock build + the FLIP-style minimize/restore animation that morphs a
// <cb-window> into and out of its <cb-dock-icon>.

import { activateWindow, focusPrevious, removeFromActiveStack } from './components/cb-window.js';
import { playerPause, stopVizLoop, isPlayerPlaying } from './midi-player.js';
import { clearHoverIf } from './canvas-grid.js';

const FADE_MS = 150;
const SHRINK_MS = 300;

// Elements inside the window that fade in/out during the animation. The
// `cb-body` includes the bulk of the contents; titlebar children animate
// alongside so the morph looks like one motion.
function getFadeEls(win) {
  return win.querySelectorAll('.cb-title, cb-close, cb-collapse, cb-body');
}

export function minimizeWindow(winOrBtn) {
  // Accept either the window itself or anything inside it (cb-close click).
  const win = winOrBtn.tagName === 'CB-WINDOW'
    ? winOrBtn
    : winOrBtn.closest('cb-window');
  if (!win || win.dataset.animating) return;
  const id = win.dataset.dockId;
  const icon = document.querySelector(`cb-dock-icon[data-target="${id}"]`);
  if (!icon) return;

  if (win.getAttribute('title') === 'Player') {
    if (isPlayerPlaying()) playerPause();
    stopVizLoop();
  }

  // Briefly show the icon (no transition) to measure its target position
  icon.style.transition = 'none';
  icon.removeAttribute('empty');
  const winRect = win.getBoundingClientRect();
  const iconWindowRect = icon.querySelector('cb-dock-icon-window').getBoundingClientRect();
  icon.setAttribute('empty', '');
  icon.offsetHeight;
  icon.style.transition = '';
  const dx = iconWindowRect.left + iconWindowRect.width/2 - (winRect.left + winRect.width/2);
  const dy = iconWindowRect.top + iconWindowRect.height/2 - (winRect.top + winRect.height/2);
  const scale = iconWindowRect.width / winRect.width;

  win.dataset.animating = '1';
  clearHoverIf(win);

  const fadeEls = getFadeEls(win);
  fadeEls.forEach(el => {
    el.style.transition = `opacity ${FADE_MS}ms ease`;
    el.style.opacity = '0';
  });

  setTimeout(() => {
    icon.setAttribute('morphing', '');
    icon.removeAttribute('empty');
    win.style.transformOrigin = 'center';
    win.style.transition = `transform ${SHRINK_MS}ms ease`;
    win.offsetHeight;
    win.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;

    setTimeout(() => {
      win.classList.add('minimized');
      win.style.transform = '';
      win.style.transition = '';
      win.style.transformOrigin = '';
      fadeEls.forEach(el => {
        el.style.opacity = '';
        el.style.transition = '';
      });
      delete win.dataset.animating;
      win.dataset.minId = id;
      icon.removeAttribute('morphing');
      win.classList.remove('active');
      removeFromActiveStack(win);
      focusPrevious();
    }, SHRINK_MS);
  }, FADE_MS);
}

export function restoreWindow(id) {
  const win = document.querySelector(`cb-window[data-min-id="${id}"]`);
  const icon = document.querySelector(`cb-dock-icon[data-target="${id}"]`);
  if (!win || !icon || win.dataset.animating) return;

  win.dataset.animating = '1';
  win.classList.remove('minimized');
  activateWindow(win);

  const winRect = win.getBoundingClientRect();
  const iconWindowRect = icon.querySelector('cb-dock-icon-window').getBoundingClientRect();
  const dx = iconWindowRect.left + iconWindowRect.width/2 - (winRect.left + winRect.width/2);
  const dy = iconWindowRect.top + iconWindowRect.height/2 - (winRect.top + winRect.height/2);
  const scale = iconWindowRect.width / winRect.width;

  icon.setAttribute('morphing', '');

  const fadeEls = getFadeEls(win);
  fadeEls.forEach(el => {
    el.style.transition = 'none';
    el.style.opacity = '0';
  });
  win.style.transformOrigin = 'center';
  win.style.transition = 'none';
  win.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
  win.offsetHeight;

  win.style.transition = `transform ${SHRINK_MS}ms ease`;
  win.style.transform = '';
  icon.setAttribute('empty', '');

  setTimeout(() => {
    fadeEls.forEach(el => {
      el.style.transition = `opacity ${FADE_MS}ms ease`;
      el.style.opacity = '';
    });

    setTimeout(() => {
      win.style.transition = '';
      win.style.transform = '';
      win.style.transformOrigin = '';
      fadeEls.forEach(el => { el.style.transition = ''; });
      delete win.dataset.animating;
      delete win.dataset.minId;
      icon.removeAttribute('morphing');
    }, FADE_MS);
  }, SHRINK_MS);
}

// Build the dock once, with a permanent slot for every titled window in a
// fixed order. Windows that start minimized retain their data-min-id so the
// icon is initially visible; windows that start open get the `empty` slot.
const DOCK_ORDER = ['About', 'Work', 'Projects', 'Timeline', 'Music', 'Player', 'Contact'];

export function initDock() {
  const dockEl = document.querySelector('cb-dock');
  if (!dockEl) return;
  DOCK_ORDER.forEach(title => {
    const win = document.querySelector(`cb-window[title="${title}"]`);
    if (!win) return;
    const id = 'dock-' + title.toLowerCase().replace(/\s+/g, '-');
    win.dataset.dockId = id;
    if (win.classList.contains('minimized')) {
      win.dataset.minId = id;
    }
    const label = (win.getAttribute('label') ||
                   (win.getAttribute('title') || '').toUpperCase()).split(/\s/)[0];
    const icon = document.createElement('cb-dock-icon');
    icon.dataset.target = id;
    icon.setAttribute('label', label);
    if (!win.classList.contains('minimized')) {
      icon.setAttribute('empty', '');
    }
    dockEl.appendChild(icon);
  });
}
