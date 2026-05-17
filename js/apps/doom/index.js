// DOOM — chocolate-doom (cloudflare/doom-wasm) running in a single
// cb-window. engine.js owns the wasm; net.js owns Trystero + the
// WebSocket polyfill; this module owns the window + the mode-picker
// state machine that overlays the canvas until a mode boots.
//
// The picker has three steps, all inside the same window:
//   1. root    — Single Player / Multi Player buttons
//   2. mp      — Host Game / Join Game / Back
//   3. join    — live match list (populated via Trystero) / Back
//
// Network connection ONLY happens when the user clicks Host Game or
// Join Game (or enters the join sub-screen, which begins scanning).
// Single-player never touches the network.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';

function doomWin() {
  return document.querySelector('cb-window[app="doom"]');
}

export function isVisible() {
  const w = doomWin();
  return !!(w && !w.classList.contains('minimized'));
}

let mountPromise = null;
function ensureMounted() {
  if (!mountPromise) mountPromise = mount();
  return mountPromise;
}

// Mode lock — first caller wins. Subsequent attempts warn and no-op
// because the wasm can't be re-instantiated in place. Reset by quit().
let bootMode    = null;        // 'sp' | 'host' | 'join'
let bootStarted = false;

// Match-list polling state. Active only while the user is on the
// "join" sub-screen of the picker. nullified when leaving the screen.
let joinScanStop = null;

export async function show() {
  await ensureMounted();
  showWindowGroup(doomWin());
  const stage = doomWin()?.querySelector('.doom-stage');
  if (stage && !bootStarted) stage.setAttribute('data-mode', 'pick');
}

export function hide() {
  const w = doomWin();
  if (w) hideWindowGroup(w);
}

export async function quit() {
  // Registry's close-tracker fires this when the last DOOM window has
  // gone away. Tear down the wasm cleanly and reset every module-local
  // flag so the next show() starts from a clean slate (mode picker
  // re-shows, fresh wasm, etc.) without needing a page reload.
  stopJoinScan();
  try {
    const { shutdownEngine } = await import('./engine.js');
    shutdownEngine();
  } catch (e) {
    console.warn('[doom] quit teardown failed:', e);
  }
  try {
    const net = await import('./net.js');
    await net.leaveLobby?.();
    await net.leaveMatch?.();
    net.uninstallPolyfill?.();
  } catch { /* net.js was never loaded — fine */ }
  // Physically evict any leftover doom cb-windows. The registry parks
  // closed windows in DOM as zombies (data-closed=1); without this the
  // next launch's show() would find a zombie and un-close it instead
  // of letting mount() create a fresh window.
  for (const w of document.querySelectorAll('cb-window[app="doom"]')) {
    w.remove();
  }
  mountPromise = null;
  bootMode     = null;
  bootStarted  = false;
}

// ── Netplay entry points ───────────────────────────────────────────────

export async function hostMatch(matchId = randomMatchId()) {
  if (bootStarted) {
    console.warn('[doom] hostMatch: engine already booted as', bootMode);
    return null;
  }
  const net = await import('./net.js');
  const m = await net.hostMatch(matchId);
  await ensureMounted();
  showWindowGroup(doomWin());
  await bootEngineWhenReady('host');
  return m;
}

export async function joinMatch(matchId, routerPubkey) {
  if (bootStarted) {
    console.warn('[doom] joinMatch: engine already booted as', bootMode);
    return null;
  }
  if (!matchId) throw new Error('joinMatch: matchId required');
  const net = await import('./net.js');
  const m = await net.joinMatch(matchId, routerPubkey);
  await ensureMounted();
  showWindowGroup(doomWin());
  await bootEngineWhenReady('join');
  return m;
}

export async function singlePlayer() {
  if (bootStarted) {
    console.warn('[doom] singlePlayer: engine already booted as', bootMode);
    return;
  }
  await bootEngineWhenReady('sp');
}

function randomMatchId() {
  return Math.random().toString(36).slice(2, 10);
}

// Dev hooks — useful for devtools testing without going through the UI.
if (typeof window !== 'undefined') {
  window.doomHost = (matchId) => hostMatch(matchId);
  window.doomJoin = (matchId, routerPubkey) => joinMatch(matchId, routerPubkey);
}

// ── Mount + picker state machine ───────────────────────────────────────

async function mount() {
  const win = await mountApp({
    app: 'doom',
    title: 'DOOM',
    minWidth: 420,
    minHeight: 340,
    body: () => loadTemplate('js/apps/doom/template.html', 'tpl-doom'),
  });
  // DOOM launches with `-2` + aspect-correction → 640×480 SDL window.
  // cb-window math: 640 (canvas) + 1px (left) + 1px (right) = 642 wide;
  // 480 (canvas) + 20px (titlebar) + 1px (top) + 1px (cb-body bottom) =
  // 502 tall. Content area lands at exactly 640×480 with zero slack.
  win.style.width = '642px';
  win.style.height = '502px';

  win.addEventListener('click', (e) => {
    const btn = e.target.closest('.doom-btn');
    if (btn && !btn.disabled) return onPickerButton(win, btn.dataset.action);
    const matchLi = e.target.closest('.doom-modes-matches li:not(.doom-modes-empty)');
    if (matchLi) return onJoinPick(win, matchLi);
  });
  return win;
}

function setModesState(win, modesState) {
  win.querySelector('.doom-modes')?.setAttribute('data-modes-state', modesState);
}

async function onPickerButton(win, action) {
  switch (action) {
    case 'sp':         return singlePlayer();
    case 'mp-menu':    return setModesState(win, 'mp');
    case 'back-root':  return setModesState(win, 'root');
    case 'host':       return hostMatch();
    case 'join-menu': {
      setModesState(win, 'join');
      startJoinScan(win);
      return;
    }
    case 'back-mp': {
      stopJoinScan();
      setModesState(win, 'mp');
      return;
    }
  }
}

async function onJoinPick(win, li) {
  const matchId = li.dataset.matchId;
  const hostPub = li.dataset.hostPubkey || null;
  if (!matchId) return;
  stopJoinScan();
  await joinMatch(matchId, hostPub);
}

// Begin live-listing matches while the user is on the join sub-screen.
// The user can Back out (stopJoinScan) without ever joining anything.
async function startJoinScan(win) {
  stopJoinScan();
  const status   = win.querySelector('.doom-modes [data-when="join"] .doom-modes-label');
  const matchesUl = win.querySelector('.doom-modes [data-when="join"] .doom-modes-matches');
  if (!status || !matchesUl) return;

  status.textContent = 'Connecting…';
  status.setAttribute('data-status', 'connecting');

  let lobbyState;
  try {
    const net = await import('./net.js');
    lobbyState = await net.joinLobby();
  } catch (err) {
    status.textContent = 'Offline (' + (err?.code || err?.message || 'error') + ')';
    status.setAttribute('data-status', 'error');
    return;
  }

  status.textContent = 'Online — scanning for matches';
  status.setAttribute('data-status', 'online');

  let lastKey = '';
  let alive = true;
  joinScanStop = () => { alive = false; };
  const tick = () => {
    if (!alive || !doomWin()?.isConnected) return;
    const matches = lobbyState ? [...lobbyState.matches.values()] : [];
    const key = matches.map(m => m.matchId + ':' + m.hostPeerId).join('|');
    if (key !== lastKey) {
      lastKey = key;
      renderMatches(matchesUl, matches);
    }
    setTimeout(tick, 500);
  };
  tick();
}

function stopJoinScan() {
  if (joinScanStop) { joinScanStop(); joinScanStop = null; }
}

function renderMatches(ul, matches) {
  ul.replaceChildren();
  if (matches.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'doom-modes-empty';
    empty.textContent = 'No matches yet…';
    ul.appendChild(empty);
    return;
  }
  for (const m of matches) {
    const li = document.createElement('li');
    li.dataset.matchId = m.matchId;
    if (m.hostPubkey) li.dataset.hostPubkey = m.hostPubkey;
    li.textContent = m.label || ('match ' + m.matchId);
    if (m.currentPlayers != null) {
      li.textContent += '  (' + m.currentPlayers + (m.maxPlayers ? '/' + m.maxPlayers : '') + ')';
    }
    ul.appendChild(li);
  }
}

async function bootEngineWhenReady(mode) {
  if (bootStarted) return;
  bootStarted = true;
  bootMode = mode;
  stopJoinScan();

  await ensureMounted();
  const win    = doomWin();
  const stage  = win?.querySelector('.doom-stage');
  const canvas = win?.querySelector('.doom-canvas');
  if (!stage || !canvas) { bootStarted = false; bootMode = null; return; }

  let probe;
  try { probe = await fetch('vendor/doom/doom.wasm', { method: 'HEAD' }); }
  catch { bootStarted = false; bootMode = null; return; }
  if (!probe.ok) { bootStarted = false; bootMode = null; return; }

  // Mode → chocolate-doom args. The -wss URL is a stub; net.js' polyfill
  // intercepts WebSocket construction so the actual URL is meaningless.
  let extraArgs = [];
  if (mode === 'host') extraArgs = ['-server', '-wss', 'ws://router/'];
  if (mode === 'join') extraArgs = ['-connect', '1', '-wss', 'ws://router/'];

  const { bootEngine } = await import('./engine.js');
  await bootEngine({ canvas, stage, extraArgs });
  stage.setAttribute('data-engine', 'ready');
  // The picker button that fired this still owns focus from the click
  // event. Once boot is done + the placeholder hides, deliberately pull
  // focus to the canvas so SDL2 sees the very next keydown.
  queueMicrotask(() => canvas.focus({ preventScroll: true }));
}
