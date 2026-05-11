// Dock: fixed slots for every window, plus the FLIP-style minimize/restore
// animation that morphs a window into and out of its dock icon.

import { activateWindow, focusPrevious, removeFromActiveStack } from './windows.js';
import { playerPause, stopVizLoop, isPlayerPlaying } from './midi-player.js';
import { clearHoverIf } from './canvas-grid.js';

const FADE_MS = 150;
const SHRINK_MS = 300;

function getFadeEls(schematic) {
  return schematic.querySelectorAll('.schematic-title, .schematic-close, .schematic-collapse, .schematic-body');
}

export function minimizeWindow(btn) {
  const schematic = btn.closest('.schematic');
  if (schematic.dataset.animating) return;
  const id = schematic.dataset.dockId;
  const icon = document.querySelector(`.dock-icon[data-target="${id}"]`);
  if (!icon) return;

  if (schematic.title === 'Player') {
    if (isPlayerPlaying()) playerPause();
    stopVizLoop();
  }

  // Briefly show the icon (no transition) to measure its target position
  icon.style.transition = 'none';
  icon.classList.remove('dock-icon-empty');
  const winRect = schematic.getBoundingClientRect();
  const iconWindowRect = icon.querySelector('.dock-icon-window').getBoundingClientRect();
  icon.classList.add('dock-icon-empty');
  icon.offsetHeight;
  icon.style.transition = '';
  const dx = iconWindowRect.left + iconWindowRect.width/2 - (winRect.left + winRect.width/2);
  const dy = iconWindowRect.top + iconWindowRect.height/2 - (winRect.top + winRect.height/2);
  const scale = iconWindowRect.width / winRect.width;

  schematic.dataset.animating = '1';
  clearHoverIf(schematic);

  const fadeEls = getFadeEls(schematic);
  fadeEls.forEach(el => {
    el.style.transition = `opacity ${FADE_MS}ms ease`;
    el.style.opacity = '0';
  });

  setTimeout(() => {
    icon.classList.add('morphing');
    icon.classList.remove('dock-icon-empty');
    schematic.style.transformOrigin = 'center';
    schematic.style.transition = `transform ${SHRINK_MS}ms ease`;
    schematic.offsetHeight;
    schematic.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;

    setTimeout(() => {
      schematic.classList.add('minimized');
      schematic.style.transform = '';
      schematic.style.transition = '';
      schematic.style.transformOrigin = '';
      fadeEls.forEach(el => {
        el.style.opacity = '';
        el.style.transition = '';
      });
      delete schematic.dataset.animating;
      schematic.dataset.minId = id;
      icon.classList.remove('morphing');
      schematic.classList.remove('active');
      removeFromActiveStack(schematic);
      focusPrevious();
    }, SHRINK_MS);
  }, FADE_MS);
}

export function restoreWindow(id) {
  const schematic = document.querySelector('.schematic[data-min-id="' + id + '"]');
  const icon = document.querySelector('.dock-icon[data-target="' + id + '"]');
  if (!schematic || !icon || schematic.dataset.animating) return;

  schematic.dataset.animating = '1';
  schematic.classList.remove('minimized');
  activateWindow(schematic);

  const winRect = schematic.getBoundingClientRect();
  const iconWindowRect = icon.querySelector('.dock-icon-window').getBoundingClientRect();
  const dx = iconWindowRect.left + iconWindowRect.width/2 - (winRect.left + winRect.width/2);
  const dy = iconWindowRect.top + iconWindowRect.height/2 - (winRect.top + winRect.height/2);
  const scale = iconWindowRect.width / winRect.width;

  icon.classList.add('morphing');

  const fadeEls = getFadeEls(schematic);
  fadeEls.forEach(el => {
    el.style.transition = 'none';
    el.style.opacity = '0';
  });
  schematic.style.transformOrigin = 'center';
  schematic.style.transition = 'none';
  schematic.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
  schematic.offsetHeight;

  schematic.style.transition = `transform ${SHRINK_MS}ms ease`;
  schematic.style.transform = '';
  icon.classList.add('dock-icon-empty');

  setTimeout(() => {
    fadeEls.forEach(el => {
      el.style.transition = `opacity ${FADE_MS}ms ease`;
      el.style.opacity = '';
    });

    setTimeout(() => {
      schematic.style.transition = '';
      schematic.style.transform = '';
      schematic.style.transformOrigin = '';
      fadeEls.forEach(el => { el.style.transition = ''; });
      delete schematic.dataset.animating;
      delete schematic.dataset.minId;
      icon.classList.remove('morphing');
    }, FADE_MS);
  }, SHRINK_MS);
}

// Build the dock once, with a permanent slot for every titled window in a
// fixed order. Windows that start minimized retain their data-min-id so the
// icon is initially visible; windows that start open get an "empty" slot.
const DOCK_ORDER = ['About', 'Work', 'Projects', 'Timeline', 'Music', 'Player', 'Contact'];

export function initDock() {
  const dockEl = document.getElementById('dock');
  DOCK_ORDER.forEach(title => {
    const schematic = document.querySelector(`.schematic[title="${title}"]`);
    if (!schematic) return;
    const id = 'dock-' + title.toLowerCase().replace(/\s+/g, '-');
    schematic.dataset.dockId = id;
    if (schematic.classList.contains('minimized')) {
      schematic.dataset.minId = id;
    }
    const titleEl = schematic.querySelector('.schematic-title');
    const labelText = (titleEl.firstChild?.nodeType === 3 ? titleEl.firstChild.textContent : titleEl.textContent).trim();
    const a = document.createElement('a');
    a.className = 'dock-icon';
    a.dataset.target = id;
    const win = document.createElement('div');
    win.className = 'dock-icon-window';
    const label = document.createElement('span');
    label.className = 'dock-icon-label';
    label.textContent = labelText;
    a.appendChild(win);
    a.appendChild(label);
    a.onclick = () => restoreWindow(id);
    if (!schematic.classList.contains('minimized')) {
      a.classList.add('dock-icon-empty');
    }
    dockEl.appendChild(a);
  });
}
