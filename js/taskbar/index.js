// Mount the bottom taskbar. Stamps the structural children inside
// <cb-taskbar>, registers a bottom strut so the WM keeps windows out of
// the taskbar's pixels, and wires up the start-button click, task
// buttons, tray flush, and clock tick.

import { reserveStrut } from '../window-manager/index.js';
import { flushPending as flushTray } from './tray.js';
import { initClock } from './clock.js';
import { initVolume } from './volume.js';
import { initTaskButtons } from './task-buttons.js';
import { initStartMenu } from './start-menu.js';
import { initShowDesktop } from './show-desktop.js';
import { initTaskbarContextMenu } from './context-menu.js';
import { initQuickLaunch } from './quick-launch.js';

export function initTaskbar() {
  const bar = document.querySelector('cb-taskbar');
  if (!bar) return;

  // Stamp child layout. Manual rather than a template so the slots stay
  // in a known order and CSS can target by tag selectors.
  while (bar.firstChild) bar.removeChild(bar.firstChild);
  const start = document.createElement('cb-start-button');
  // Quick Launch strip — Win98-style pinned-app launchers between the
  // start button and the task buttons. quick-launch.js owns the icons.
  const quickLaunch = document.createElement('div');
  quickLaunch.className = 'cb-quick-launch';
  const tasks = document.createElement('div');
  tasks.className = 'cb-tasks';
  const tray = document.createElement('cb-tray');
  const clock = document.createElement('cb-clock');
  const showDesktop = document.createElement('cb-show-desktop');
  bar.appendChild(start);
  bar.appendChild(quickLaunch);
  bar.appendChild(tasks);
  bar.appendChild(tray);
  bar.appendChild(clock);
  bar.appendChild(showDesktop);

  // Reserve the bottom edge with the WM. Function form so display:none
  // (saver-active) collapses the strut automatically.
  reserveStrut({ edge: 'bottom', size: () => bar.offsetHeight });

  // Start button click — wired in step 8 (start menu). For now dispatch
  // a placeholder event so the click is visible during development.
  start.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('cb-start:toggle'));
  });

  initTaskButtons();
  initQuickLaunch();
  initClock();
  initVolume();
  initStartMenu();
  initShowDesktop();
  initTaskbarContextMenu();
  flushTray();
}
