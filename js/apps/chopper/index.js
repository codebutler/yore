// Chopper — faithful Armor Alley homage. Side-scrolling 2D RTS with
// player-flown helicopter, autonomous ground armies, three difficulty
// levels, and P2P multiplayer. See docs/superpowers/specs/2026-05-17-
// chopper-design.md for the full design.
//
// This module is the public surface (show/hide/quit/isVisible) and
// owns the cb-window mount. Game simulation lives in game.js;
// rendering in render.js; input in input.js. Lifecycle mirrors the
// pinball pattern: the window stays in DOM across hide/show, so a
// paused match is resumed instead of restarted.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { loadTemplate } from '../../template-loader.js';
import { createGame, WORLD_H, WORLD_W } from './game.js';
import { createAI } from './ai.js';
import { renderFrame, readTheme, renderRadar } from './render.js';
import { attachInput } from './input.js';
import { createAlerts } from './alerts.js';
import * as sound from './sound.js';
import { openLobby } from './lobby.js';
import { hostMatch, joinMatch, leaveLobby } from './net.js';

const TITLE = 'Chopper';

let win = null;
let mountPromise = null;
let canvas = null;
let ctx = null;
let game = null;
let ai = null;
let rafId = null;
let lastT = 0;
let camera = { x: 0, y: 0, w: 640, h: WORLD_H };
let theme = null;
let input = null;
let radarCanvas = null;
let radarCtx = null;
let overlayEl = null;
let orderPanelEl = null;
// Statusbar element refs — cached once after the template mounts so we
// don't querySelector on every frame.
let hpBarFill = null;
let fuelBarFill = null;
let ammoEl = null;
let baseHpEl = null;
let fundsEl = null;
let alertBarEl = null;
let alerts = null;
let menuEl = null;
let lobbyEl = null;
let paused = false;
// Last-selected difficulty drives restart() from the game-over overlay.
// Updated whenever the user picks a New Game option from the menu.
let currentDifficulty = 'armor-alley';

function findWin() { return document.querySelector(`cb-window[title="${TITLE}"]`); }

export function isVisible() {
  const w = win || findWin();
  return !!(w && !w.classList.contains('minimized') && !w.dataset.closed);
}

export async function show() {
  await ensureMounted();
  showWindowGroup(win);
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function quit() {
  stopLoop();
  sound.stopRotor();
  if (input) { input.teardown(); input = null; }
}

function ensureMounted() {
  if (!mountPromise) mountPromise = init();
  return mountPromise;
}

async function init() {
  win = await mountApp({
    app: 'chopper',
    title: TITLE,
    minimized: true,
    minWidth: 720,
    minHeight: 440,
    body: () => loadTemplate('js/apps/chopper/template.html', 'tpl-chopper'),
  });
  if (!win.style.width)  win.style.width  = '960px';
  if (!win.style.height) win.style.height = '480px';

  canvas = win.querySelector('.chopper-canvas');
  ctx    = canvas.getContext('2d');
  radarCanvas = win.querySelector('.chopper-radar-canvas');
  radarCtx    = radarCanvas.getContext('2d');
  overlayEl   = win.querySelector('.chopper-overlay');
  orderPanelEl = win.querySelector('.chopper-order-panel');
  for (const btn of orderPanelEl.querySelectorAll('.chopper-order-row')) {
    btn.addEventListener('click', () => {
      game.queueOrder('player', btn.dataset.unit);
      refreshOrderPanel();
    });
  }
  cacheStatusEls();
  alertBarEl = win.querySelector('.chopper-alert-bar');
  alerts = createAlerts(alertBarEl, { onPush: () => sound.pip() });
  lobbyEl = win.querySelector('.chopper-lobby');
  wireMuteButton();
  wireMenu();
  sizeCanvas();
  sizeRadar();

  const ro = new ResizeObserver(() => { sizeCanvas(); sizeRadar(); });
  ro.observe(canvas);
  ro.observe(radarCanvas);

  game = createGame({ difficulty: currentDifficulty });
  ai   = createAI(game, currentDifficulty);
  theme = readTheme(win);

  // Initial camera; sizeCanvas() above has already set camera.w/h, but
  // re-initialize x/y here so a fresh game starts at the left edge.
  // updateCamera() will pan it to follow the player chopper each frame.
  camera.x = 0;
  camera.y = 0;

  input = attachInput(win, canvas, {
    getCamera: () => camera,
    getCanvasSize: () => ({ cw: canvas.width, ch: canvas.height }),
    onMissileLaunch: () => game.launchSmartMissile('player'),
    onOrderToggle: (open) => {
      orderPanelEl.hidden = !open;
      if (open) refreshOrderPanel();
    },
    onOrderUnit: (id) => {
      game.queueOrder('player', id);
      refreshOrderPanel();
    },
    // P-key (and Escape in future) toggles the pause menu. Routed
    // through the same togglePause() that the toolbar Pause button
    // calls, so the two paths stay in sync.
    onPauseToggle: () => togglePause(),
  });

  // Open the menu the first time the window mounts. The user picks a
  // difficulty (or Resume on subsequent opens) before the sim runs.
  openMenu(true);

  startLoop();
  return win;
}

// Install the pause-menu click listener exactly once. Subsequent
// open/close calls only flip visibility — no extra listeners.
function wireMenu() {
  menuEl = win.querySelector('.chopper-pause-menu');
  // Async handler: Net Battle awaits the lobby Promise. Other branches
  // are synchronous but inherit the async wrapper so we don't need two
  // separate listeners.
  menuEl.addEventListener('click', async (e) => {
    const act = e.target.closest('button')?.dataset.act;
    if (!act) return;
    if (act === 'resume') { closeMenu(); return; }
    if (act === 'quit')   { closeMenu(); hide(); return; }
    if (act.startsWith('new-')) {
      const diff = act.slice(4);
      if (diff === 'net-battle') {
        // Hide the menu while the lobby is up; the full match-start
        // flow (countdown, host vs joiner role wiring, snapshot sync)
        // lands in Task 27. For now we only get as far as "we're in the
        // match room — waiting for the other peer".
        closeMenu();
        const statusEl = lobbyEl.querySelector('.chopper-lobby-status');
        const result = await openLobby(lobbyEl, statusEl);
        if (result.kind === 'cancel') {
          leaveLobby();
          openMenu(true);
          return;
        }
        if (result.kind === 'host') {
          const m = await hostMatch();
          // No pause menu, no lobby — just the world canvas with a
          // status message superimposed via the pause-menu title until
          // Task 27 ships proper "waiting for opponent" UI.
          menuEl.querySelector('.chopper-menu-title').textContent =
            `Hosting ${m.matchId} — waiting for opponent…`;
          menuEl.querySelector('[data-act="resume"]').hidden = true;
          menuEl.classList.add('is-visible');
          menuEl.hidden = false;
          paused = true;
          return;
        }
        if (result.kind === 'join') {
          await joinMatch(result.matchId);
          menuEl.querySelector('.chopper-menu-title').textContent =
            'Joining match — waiting for host…';
          menuEl.querySelector('[data-act="resume"]').hidden = true;
          menuEl.classList.add('is-visible');
          menuEl.hidden = false;
          paused = true;
          return;
        }
        return;
      }
      closeMenu();
      currentDifficulty = diff;
      // Clear any lingering game-over overlay from the previous match
      // so the new game's frames render unobscured.
      if (overlayEl) overlayEl.classList.remove('is-visible');
      game = createGame({ difficulty: diff });
      ai   = createAI(game, diff);
    }
  });

  // Toolbar New Game button always reopens the menu (initial=true so
  // Resume is hidden — picking a difficulty starts a fresh match).
  const newBtn = win.querySelector('[data-act="new-game"]');
  if (newBtn) newBtn.addEventListener('click', () => openMenu(true));

  // Toolbar Pause button mirrors P-key + Escape behavior.
  const pauseBtn = win.querySelector('[data-act="pause"]');
  if (pauseBtn) {
    pauseBtn.hidden = false;
    pauseBtn.addEventListener('click', () => togglePause());
  }
}

function openMenu(initial = false) {
  if (!menuEl) return;
  menuEl.querySelector('.chopper-menu-title').textContent = initial ? 'CHOPPER' : 'PAUSED';
  menuEl.querySelector('[data-act="resume"]').hidden = initial;
  menuEl.classList.add('is-visible');
  menuEl.hidden = false;
  paused = true;
}

function closeMenu() {
  if (!menuEl) return;
  menuEl.classList.remove('is-visible');
  menuEl.hidden = true;
  paused = false;
}

function togglePause() {
  if (paused) closeMenu();
  else openMenu(false);
}

function sizeCanvas() {
  const r = canvas.getBoundingClientRect();
  // Use CSS pixels for the canvas backing store; the world→screen
  // transform in render.js scales world coords to whatever size we set.
  canvas.width  = Math.max(1, Math.round(r.width));
  canvas.height = Math.max(1, Math.round(r.height));
  camera.w = canvas.width;
  camera.h = canvas.height * (WORLD_H / 360);
}

function sizeRadar() {
  if (!radarCanvas) return;
  const r = radarCanvas.getBoundingClientRect();
  radarCanvas.width  = Math.max(1, Math.round(r.width));
  radarCanvas.height = 28;
}

// Wire the toolbar mute button: glyph + click handler. The icon set
// (pixelarticons) ships volume-2 (sound) and volume-x (muted) — we
// swap the span class on each toggle. Per project convention we
// never use a unicode glyph for UI; this stays an SVG icon font.
function wireMuteButton() {
  const btn = win.querySelector('.chopper-mute');
  if (!btn) return;
  const render = () => {
    const cls = sound.isMuted() ? 'px-volume-x' : 'px-volume-2';
    btn.innerHTML = `<span class="px-icon ${cls}"></span>`;
  };
  render();
  btn.addEventListener('click', () => {
    sound.setMuted(!sound.isMuted());
    render();
  });
}

// Stash statusbar element refs once. The template never re-renders these
// across hide/show, so a single cache lives for the window's lifetime.
function cacheStatusEls() {
  hpBarFill   = win.querySelector('.chopper-bar-fill[data-bar="hp"]');
  fuelBarFill = win.querySelector('.chopper-bar-fill[data-bar="fuel"]');
  ammoEl      = win.querySelector('.chopper-stat-val[data-stat="ammo"]');
  baseHpEl    = win.querySelector('.chopper-stat-val[data-stat="base-hp"]');
  fundsEl     = win.querySelector('.chopper-funds-val');
}

// Push current game state into the statusbar each frame. Bails out
// silently if the player heli has been deleted (multiplayer edge case
// before Task 27 wiring lands) — bars hold their last value.
function updateStatusbar() {
  const h = game.state.helicopters.find(x => x.side === 'player');
  if (!h) return;
  hpBarFill.style.width   = (Math.max(0, h.hp / 25) * 100) + '%';
  fuelBarFill.style.width = (Math.max(0, h.fuel) * 100) + '%';
  ammoEl.textContent = `${Math.floor(h.ammo.gun)} / ${Math.floor(h.ammo.bomb)} / ${Math.floor(h.ammo.missile)}`;
  const myBase = game.state.bases.find(b => b.side === 'player');
  baseHpEl.textContent = String(Math.max(0, Math.floor(myBase?.hp ?? 0)));
  fundsEl.textContent  = String(game.state.funds.player);
  refreshOrderPanel();
}

// Disable order-panel buttons the player can't afford. Costs live in
// the markup (.cost span) so this stays in sync with template.html
// without re-importing UNITS here.
function refreshOrderPanel() {
  if (!orderPanelEl) return;
  for (const btn of orderPanelEl.querySelectorAll('.chopper-order-row')) {
    const cost = +btn.querySelector('.cost').textContent;
    btn.disabled = game.state.funds.player < cost;
  }
}

function startLoop() {
  if (rafId !== null) return;
  lastT = performance.now();
  const tick = (now) => {
    rafId = requestAnimationFrame(tick);
    if (!win || win.classList.contains('minimized')) { lastT = now; return; }
    const dt = Math.min(50, now - lastT);
    lastT = now;
    if (input) {
      input.updateWorldAim();
      game.input('player', {
        aimX: input.state.aimX,
        aimY: input.state.aimY,
        firing: input.state.firing,
        bombing: input.state.bombing,
      });
    }
    // AI runs BEFORE game.tick so its inputs (enemy heli aim/fire,
    // queued orders) land before the integrator reads them this frame.
    // Pause gates BOTH; the player's own input still flows above so
    // aim updates while paused (cosmetic).
    if (!paused) {
      ai.tick(dt);
      game.tick(dt);
    }
    updateCamera();
    renderFrame(ctx, game, camera, theme);
    renderRadar(radarCtx, game, camera, theme);
    updateStatusbar();
    // Drain new alert tags emitted by the simulation into the bar,
    // then advance the typewriter by this frame's delta.
    if (game.state.alerts && game.state.alerts.length) {
      for (const a of game.state.alerts) alerts.push(a);
      game.state.alerts.length = 0;
    }
    alerts.tick(now);
    // Rotor sound tracks the player chopper's life + speed; stops on
    // death and on quit().
    const myHeli = game.state.helicopters.find(h => h.side === 'player');
    if (myHeli?.alive) {
      sound.startRotor();
      sound.setRotorIntensity(Math.min(1, Math.hypot(myHeli.vx, myHeli.vy) * 4));
    } else {
      sound.stopRotor();
    }
    // Drain one-shot sfx events from the sim. Guard each lookup so a
    // typo in game.js doesn't throw inside the RAF loop.
    if (game.state.sfx && game.state.sfx.length) {
      for (const k of game.state.sfx) {
        const fn = sound[k];
        if (typeof fn === 'function') fn();
      }
      game.state.sfx.length = 0;
    }
    // Game-over overlay: only mutate DOM / attach a listener on the
    // transition into the gameover state (not every frame).
    if (game.state.over && overlayEl && !overlayEl.classList.contains('is-visible')) {
      showGameOverOverlay(game.state.over === 'player');
    }
  };
  rafId = requestAnimationFrame(tick);
}

function stopLoop() {
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
}

// Center the camera on the player helicopter, clamped so we never
// scroll past the world edges. Runs after game.tick() so the camera
// tracks the post-integration position.
function updateCamera() {
  const heli = game.state.helicopters.find(h => h.side === 'player');
  if (!heli) return;
  let cx = heli.x - camera.w / 2;
  cx = Math.max(0, Math.min(WORLD_W - camera.w, cx));
  camera.x = cx;
}

// Populate the overlay (using safe DOM APIs, not innerHTML), show
// it, and attach a one-shot click handler that restarts the match.
function showGameOverOverlay(won) {
  overlayEl.textContent = '';
  const title = document.createElement('div');
  title.className = 'chopper-overlay-title';
  title.textContent = won ? 'VICTORY' : 'DEFEAT';
  const sub = document.createElement('div');
  sub.className = 'chopper-overlay-sub';
  sub.textContent = 'Click to play again';
  overlayEl.appendChild(title);
  overlayEl.appendChild(sub);
  overlayEl.classList.add('is-visible');
  overlayEl.addEventListener('click', restart, { once: true });
}

// Throw away the finished match and start a new one. The RAF loop
// keeps the same `game` binding via the module-level `let`, so we
// just reassign and the next frame picks up the new state.
function restart() {
  overlayEl.classList.remove('is-visible');
  game = createGame({ difficulty: currentDifficulty });
  ai   = createAI(game, currentDifficulty);
}
