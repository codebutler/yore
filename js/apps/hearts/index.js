// Hearts — single-game windowed app. Thin shell around hearts.js (the
// game module formerly bundled into the multi-game Cards app). The game
// itself owns its own status/score/pass UI inside the board.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { activateWindow } from '../../windows.js';
import { isTextInput } from '../../keyboard.js';
import { mountWindow } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { makeHistory } from '../../card-engine/history.js';
import { isMuted, setMuted, play as sfx } from '../../card-engine/sfx.js';
import { getState, setState, recordWin, recordLoss } from '../../card-engine/persist.js';

import * as hearts from './hearts.js';

const TITLE = 'Hearts';
const GAME_ID = 'hearts';

let mountPromise = null;
let handle = null;
let win = null;
let boardEl = null;
let newBtn = null;
let muteBtn = null;

function findWin() { return document.querySelector(`cb-window[title="${TITLE}"]`); }

export function isVisible() {
  const w = findWin();
  return !!(w && !w.classList.contains('minimized'));
}

export async function show() {
  await ensureMounted();
  showWindowGroup(findWin());
}

export function hide() {
  const w = findWin();
  if (w) hideWindowGroup(w);
}

function ensureMounted() {
  if (!mountPromise) mountPromise = init();
  return mountPromise;
}

function makeCtx() {
  return {
    history: makeHistory(200),
    markDirty() { saveState(); },
    onWin()  { recordWin(GAME_ID); },
    onLose() { recordLoss(GAME_ID); },
    restore: getState(GAME_ID),
  };
}

function saveState() {
  if (!handle) return;
  try {
    setState(GAME_ID, handle.serialize());
  } catch (e) {
    console.warn('[hearts] serialize failed:', e);
  }
}

function refreshChrome() {
  if (muteBtn) {
    const ic = muteBtn.querySelector('.px-icon');
    if (ic) ic.className = 'px-icon ' + (isMuted() ? 'px-volume-x' : 'px-volume-2');
    muteBtn.setAttribute('aria-pressed', isMuted() ? 'true' : 'false');
  }
}

function onNewClick() {
  if (!handle) return;
  activateWindow(win);
  handle.newGame();
  saveState();
  sfx('deal');
}

function onMuteClick() {
  setMuted(!isMuted());
  refreshChrome();
}

function onKey(e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.key === 'n' || e.key === 'N') { onNewClick(); return true; }
  if (e.key === 'm' || e.key === 'M') { onMuteClick(); return true; }
  return false;
}

async function init() {
  win = await mountWindow({
    app: 'hearts',
    title: TITLE,
    minimized: true,
    body: () => loadTemplate('js/apps/hearts/template.html', 'tpl-hearts'),
  });

  boardEl = /** @type {HTMLElement} */ (win.querySelector('#hearts-board'));
  newBtn  = win.querySelector('#hearts-new');
  muteBtn = win.querySelector('#hearts-mute');

  const min = hearts.MIN_W && hearts.MIN_H ? { w: hearts.MIN_W, h: hearts.MIN_H } : { w: 720, h: 500 };
  boardEl.style.width  = min.w + 'px';
  boardEl.style.height = min.h + 'px';

  newBtn.addEventListener('click', onNewClick);
  muteBtn.addEventListener('click', onMuteClick);
  win.setKeyHandler(onKey);

  handle = hearts.mount(boardEl, makeCtx());
  refreshChrome();
}
