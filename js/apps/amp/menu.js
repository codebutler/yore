// MIDI backend selector context menu. Wired up by Amp's
// ensureMounted() on first launch — listens for right-click anywhere
// in the Amp cluster OR a click on the #amp-settings gear button,
// opens a small menu, and on selection writes localStorage and reloads
// the page so main.js re-reads the choice.

import { wireContextMenuKeyboard } from '../../context-menu-keyboard.js';
import { storage } from '../../app-state.js';
import { isAudioMode } from './index.js';

const TAG = '[backend-menu]';
const debug = storage.get('cb-menu-debug') !== '0';
const log = (...args) => { if (debug) console.log(TAG, ...args); };

const OPTIONS = [
  { key: 'fluidsynth:GeneralUser-GS', backend: 'fluidsynth', sf: 'soundfonts/GeneralUser-GS.sf2', label: 'FluidSynth · GeneralUser GS' },
  { key: 'fluidsynth:Meowsic-Cat',    backend: 'fluidsynth', sf: 'soundfonts/Meowsic-Cat.sf2',    label: 'FluidSynth · Meowsic Cat 🐱' },
  { key: 'hybrid',                    backend: 'hybrid',     sf: null,                            label: 'FluidSynth · Hybrid Cat Vocals 🐱🎤' },
  { key: 'soundfont',                 backend: 'soundfont',  sf: null,                            label: 'Soundfont · MIDI.js / FluidR3 GM' },
];

function currentKey() {
  const b = storage.get('cb-backend', 'fluidsynth');
  const sf = storage.get('cb-soundfont', '');
  if (b === 'hybrid') return 'hybrid';
  if (b === 'soundfont') return 'soundfont';
  if (sf.indexOf('Meowsic') >= 0) return 'fluidsynth:Meowsic-Cat';
  return 'fluidsynth:GeneralUser-GS';
}

let activeUnregister = null;
function closeMenu() {
  if (activeUnregister) { activeUnregister(); activeUnregister = null; }
  const m = document.getElementById('amp-context-menu');
  if (m) { log('closeMenu'); m.remove(); }
}

async function applySelection(opt) {
  log('applySelection', opt);
  closeMenu();
  // The backend menu can only open from Amp's own context menu, so
  // by the time we get here the Amp module has already been loaded.
  // Dynamic-import resolves from cache.
  try {
    const { swapBackend } = await import('./index.js');
    await swapBackend(opt.backend, opt.sf);
    log('swap complete');
    return;
  } catch (e) {
    console.error('[backend-menu] swap failed, falling back to reload', e);
  }
  storage.set('cb-backend', opt.backend);
  if (opt.sf) storage.set('cb-soundfont', opt.sf);
  else storage.remove('cb-soundfont');
  location.reload();
}

function openMenu(x, y) {
  log('openMenu at', x, y);
  closeMenu();
  const menu = document.createElement('div');
  menu.id = 'amp-context-menu';
  menu.className = 'cb-context-menu';
  menu.style.left = Math.min(x, window.innerWidth - 260) + 'px';
  menu.style.top  = Math.min(y, window.innerHeight - 140) + 'px';

  const header = document.createElement('div');
  header.className = 'cb-context-menu-header';
  header.textContent = 'MIDI BACKEND';
  menu.appendChild(header);

  const cur = currentKey();
  log('current key', cur);
  const kbItems = [];
  OPTIONS.forEach((opt) => {
    const item = document.createElement('div');
    item.className = 'cb-context-menu-item' + (opt.key === cur ? ' is-current' : '');
    item.textContent = opt.label;
    // Fire on pointerdown to win the race with the outside-click closer.
    item.addEventListener('pointerdown', (e) => {
      log('item pointerdown', opt.key);
      e.preventDefault();
      e.stopPropagation();
      applySelection(opt);
    });
    menu.appendChild(item);
    kbItems.push({ el: item, label: opt.label, activate: () => applySelection(opt) });
  });

  document.body.appendChild(menu);
  // .cb-context-menu starts at opacity 0 with a transition; .open is the
  // visible state. Without it the menu is in the DOM but invisible.
  requestAnimationFrame(() => menu.classList.add('open'));
  activeUnregister = wireContextMenuKeyboard(menu, kbItems, closeMenu);
  log('menu mounted with', OPTIONS.length, 'items');

  // Close on the next pointerdown OUTSIDE the menu. Inside-the-menu
  // pointerdowns are absorbed by the item handler above before this fires.
  setTimeout(() => {
    function onOutside(ev) {
      if (menu.contains(ev.target)) return;
      log('outside click — closing');
      closeMenu();
      document.removeEventListener('pointerdown', onOutside, true);
    }
    document.addEventListener('pointerdown', onOutside, true);
  }, 0);
}

export function initBackendMenu() {
  // Trigger 1: right-click anywhere in the Amp cluster.
  document.addEventListener('contextmenu', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const win = target && target.closest ? target.closest('cb-window[group="amp"]') : null;
    if (!win) return;
    log('contextmenu on group=amp', win.getAttribute('title'));
    e.preventDefault();
    // Backends drive MIDI synthesis only; suppress while an audio file
    // is playing through the <audio> element.
    if (isAudioMode()) { log('suppressed — audio mode'); return; }
    openMenu(e.clientX, e.clientY);
  });

  // Trigger 2: click on the gear button in the Amp controls.
  document.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const btn = target && target.closest ? target.closest('#amp-settings') : null;
    if (!btn) return;
    log('gear button click');
    e.preventDefault();
    if (isAudioMode()) { log('suppressed — audio mode'); return; }
    const r = btn.getBoundingClientRect();
    openMenu(r.left, r.top - 8);
  });

  log('initialised');
}
