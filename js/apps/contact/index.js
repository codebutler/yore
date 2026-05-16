// "Contact" shell — file-grid populated by render.js.

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';

let win = null;

export function isContactVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

let mountPromise = null;
export function ensureMounted() {
  if (mountPromise) return mountPromise;
  mountPromise = mountApp({
    title: 'Contact', minimized: true, startClosed: true,
    body: () => loadTemplate('templates/shells.html', 'tpl-contact'),
  }).then(w => { win = w; });
  return mountPromise;
}

export async function showContact() {
  await ensureMounted();
  showWindowGroup(win);
}

export function hideContact() {
  if (win) hideWindowGroup(win);
}
