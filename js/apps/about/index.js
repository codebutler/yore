// "About" shell — paragraph stack populated by render.js.

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';

let win = null;

export function isAboutVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

let mountPromise = null;
export function ensureMounted() {
  if (mountPromise) return mountPromise;
  mountPromise = mountApp({
    title: 'About', label: 'ABOUT.md', minimized: true, startClosed: true,
    body: () => loadTemplate('templates/shells.html', 'tpl-about'),
  }).then(w => { win = w; });
  return mountPromise;
}

export async function showAbout() {
  await ensureMounted();
  showWindowGroup(win);
}

export function hideAbout() {
  if (win) hideWindowGroup(win);
}
