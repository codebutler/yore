// "Work / Archive" shell — twin file-grids populated by render.js.

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';

let win = null;

export function isWorkVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

let mountPromise = null;
export function ensureMounted() {
  if (mountPromise) return mountPromise;
  mountPromise = mountApp({
    title: 'Work', minId: 'min-work', minimized: true,
    label: 'WORK', labelSuffix: ' / ARCHIVE',
    body: () => loadTemplate('templates/shells.html', 'tpl-work'),
  }).then(w => { win = w; });
  return mountPromise;
}

export async function showWork() {
  await ensureMounted();
  showWindowGroup(win);
}

export function hideWork() {
  if (win) hideWindowGroup(win);
}
