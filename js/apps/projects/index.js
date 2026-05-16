// "Projects / Archive" shell — twin file-grids populated by render.js.

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';

let win = null;

export function isProjectsVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

let mountPromise = null;
export function ensureMounted() {
  if (mountPromise) return mountPromise;
  mountPromise = mountApp({
    title: 'Projects', minId: 'min-projects', minimized: true,
    label: 'PROJECTS', labelSuffix: ' / ARCHIVE',
    body: () => loadTemplate('templates/shells.html', 'tpl-projects'),
  }).then(w => { win = w; });
  return mountPromise;
}

export async function showProjects() {
  await ensureMounted();
  showWindowGroup(win);
}

export function hideProjects() {
  if (win) hideWindowGroup(win);
}
