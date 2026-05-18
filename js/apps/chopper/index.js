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
import {
  hostMatch, joinMatch, leaveLobby, leaveMatch,
  sendState, sendInput,
  onState, onInput, onPeerJoined, onPeerLeft,
} from './net.js';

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

// ── Multiplayer ──────────────────────────────────────────────────────────
// When `mp` is null we're in single-player; ai.tick + game.tick run
// locally as usual. When `mp` is set, the RAF loop branches:
//   - host:   feeds local player input, ticks the sim, broadcasts at
//             STATE_HZ. The joiner's input arrives via onInput() and is
//             fed into the 'enemy' side.
//   - joiner: sends local input to the host each frame and does NOT
//             tick the sim — the most recent applySnapshot() drives the
//             renderer. Camera + colors flip via viewSide='enemy'.
let mp = null;            // null | { role: 'host'|'joiner' }
let mpInputOff = null;    // unsubscribe from onInput  (host only)
let mpStateOff = null;    // unsubscribe from onState  (joiner only)
let mpPeerLeftOff = null; // unsubscribe from onPeerLeft

const STATE_HZ = 20;
let lastStateSentMs = 0;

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
  // If we were in a match, leave it so the peer's onPeerLeave handler
  // fires and they get a forfeit win instead of a hung match.
  if (mp) endMatch();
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
        // If a prior match is still wired up (e.g. user opens New Game
        // mid-match), tear it down before entering the lobby flow.
        if (mp) endMatch();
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
          // The lobby is hidden by openLobby's cleanup; show a banner
          // via the pause menu title until the joiner arrives.
          menuEl.querySelector('.chopper-menu-title').textContent =
            `Hosting ${m.matchId} — waiting for opponent…`;
          menuEl.querySelector('[data-act="resume"]').hidden = true;
          menuEl.classList.add('is-visible');
          menuEl.hidden = false;
          paused = true;
          // When the joiner connects, swap into match mode.
          const off = onPeerJoined(async () => {
            off();
            menuEl.classList.remove('is-visible');
            menuEl.hidden = true;
            lobbyEl.classList.remove('is-visible');
            lobbyEl.hidden = true;
            paused = false;
            await startMatchGame('host');
          });
          return;
        }
        if (result.kind === 'join') {
          await joinMatch(result.matchId);
          lobbyEl.classList.remove('is-visible');
          lobbyEl.hidden = true;
          await startMatchGame('joiner');
          return;
        }
        return;
      }
      closeMenu();
      // Switching to a single-player difficulty mid-match: tear down
      // the MP state so the RAF loop reverts to the SP branch.
      if (mp) endMatch();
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
// silently if the local heli is gone (e.g. mid-rebuild) — bars hold
// their last value. `viewSide` is the side the local peer plays
// ('player' for host/SP, 'enemy' for joiner) so MP joiners see their
// own fuel/ammo/funds in the bar, not the host's.
function updateStatusbar(viewSide = 'player') {
  const h = game.state.helicopters.find(x => x.side === viewSide);
  if (!h) return;
  hpBarFill.style.width   = (Math.max(0, h.hp / 25) * 100) + '%';
  fuelBarFill.style.width = (Math.max(0, h.fuel) * 100) + '%';
  ammoEl.textContent = `${Math.floor(h.ammo.gun)} / ${Math.floor(h.ammo.bomb)} / ${Math.floor(h.ammo.missile)}`;
  const myBase = game.state.bases.find(b => b.side === viewSide);
  baseHpEl.textContent = String(Math.max(0, Math.floor(myBase?.hp ?? 0)));
  fundsEl.textContent  = String(game.state.funds[viewSide] ?? 0);
  refreshOrderPanel(viewSide);
}

// Disable order-panel buttons the player can't afford. Costs live in
// the markup (.cost span) so this stays in sync with template.html
// without re-importing UNITS here. In MP the joiner's "side" for
// funds is 'enemy'; in SP/host it's 'player'.
function refreshOrderPanel(viewSide = 'player') {
  if (!orderPanelEl) return;
  const funds = game.state.funds[viewSide] ?? 0;
  for (const btn of orderPanelEl.querySelectorAll('.chopper-order-row')) {
    const cost = +btn.querySelector('.cost').textContent;
    btn.disabled = funds < cost;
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
    // The local input bundle is shared across all three branches
    // (single-player, host, joiner) — compute once.
    let inputPacket = null;
    if (input) {
      input.updateWorldAim();
      inputPacket = {
        aimX: input.state.aimX,
        aimY: input.state.aimY,
        firing: input.state.firing,
        bombing: input.state.bombing,
      };
    }
    if (mp) {
      // ── Multiplayer ────────────────────────────────────────────
      if (mp.role === 'host') {
        // Host: own input drives 'player'; joiner input arrives via
        // onInput → game.input('enemy', …) outside this loop.
        if (inputPacket) game.input('player', inputPacket);
        if (!paused) {
          game.tick(dt);
          // Broadcast at STATE_HZ (every 50ms at 20 Hz).
          lastStateSentMs += dt;
          if (lastStateSentMs >= 1000 / STATE_HZ) {
            lastStateSentMs = 0;
            sendState(game.serialize());
          }
        }
      } else {
        // Joiner: send input to the host; never tick the sim locally.
        // The most recent snapshot (already applied via onState) is
        // what drives the renderer.
        if (inputPacket) sendInput(inputPacket);
      }
    } else {
      // ── Single-player ──────────────────────────────────────────
      if (inputPacket) game.input('player', inputPacket);
      // AI runs BEFORE game.tick so its inputs (enemy heli aim/fire,
      // queued orders) land before the integrator reads them this frame.
      // Pause gates BOTH; the player's own input still flows above so
      // aim updates while paused (cosmetic).
      if (!paused) {
        ai?.tick(dt);
        game.tick(dt);
      }
    }
    // `viewSide` decides whose side is rendered in --c-fg. Joiner is
    // the 'enemy' from the host's perspective; host & single-player
    // are both 'player'.
    const viewSide = (mp?.role === 'joiner') ? 'enemy' : 'player';
    updateCamera(viewSide);
    renderFrame(ctx, game, camera, theme, viewSide);
    renderRadar(radarCtx, game, camera, theme, viewSide);
    updateStatusbar(viewSide);
    // Drain new alert tags emitted by the simulation into the bar,
    // then advance the typewriter by this frame's delta. Both peers
    // see the same alerts — the joiner gets them via the snapshot.
    if (game.state.alerts && game.state.alerts.length) {
      for (const a of game.state.alerts) alerts.push(a);
      game.state.alerts.length = 0;
    }
    alerts.tick(now);
    // Rotor sound tracks the local peer's chopper, which is on the
    // viewSide ('player' for host/SP, 'enemy' for joiner).
    const myHeli = game.state.helicopters.find(h => h.side === viewSide);
    if (myHeli?.alive) {
      sound.startRotor();
      sound.setRotorIntensity(Math.min(1, Math.hypot(myHeli.vx, myHeli.vy) * 4));
    } else {
      sound.stopRotor();
    }
    // Drain one-shot sfx events from the sim. Both peers play sounds —
    // the joiner's snapshot carries the host's sfx queue.
    if (game.state.sfx && game.state.sfx.length) {
      for (const k of game.state.sfx) {
        const fn = sound[k];
        if (typeof fn === 'function') fn();
      }
      game.state.sfx.length = 0;
    }
    // Game-over overlay: only mutate DOM / attach a listener on the
    // transition into the gameover state (not every frame). "Won?"
    // is local: in MP, viewSide matches the winning side iff WE won.
    if (game.state.over && overlayEl && !overlayEl.classList.contains('is-visible')) {
      showGameOverOverlay(game.state.over === viewSide);
    }
  };
  rafId = requestAnimationFrame(tick);
}

function stopLoop() {
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
}

// Center the camera on the local peer's helicopter, clamped so we never
// scroll past the world edges. Runs after game.tick() so the camera
// tracks the post-integration position. The joiner's "own" heli is the
// 'enemy' side from the host's perspective — viewSide picks that up.
function updateCamera(viewSide = 'player') {
  const heli = game.state.helicopters.find(h => h.side === viewSide);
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
// just reassign and the next frame picks up the new state. Net Battle
// rematches go through the menu (Task 28 covers in-game rematch), so
// here we always drop back to single-player.
function restart() {
  overlayEl.classList.remove('is-visible');
  if (mp) {
    endMatch();
    // Net Battle has no SP analog; fall back to armor-alley so the
    // post-forfeit screen has something playable behind the menu.
    currentDifficulty = 'armor-alley';
  }
  game = createGame({ difficulty: currentDifficulty });
  ai   = createAI(game, currentDifficulty);
}

// Start a Net Battle game in `role` ('host' | 'joiner'). Allocates a
// fresh game in net-battle difficulty, wires the transport listeners,
// and disables the AI (multiplayer has two human pilots — no bot).
// Caller is responsible for closing the lobby / pause menu first.
async function startMatchGame(role) {
  mp = { role };
  // Clear any prior overlay (e.g. previous game's VICTORY screen).
  if (overlayEl) overlayEl.classList.remove('is-visible');
  currentDifficulty = 'net-battle';
  game = createGame({ difficulty: 'net-battle' });
  ai   = null;
  // Reset the broadcast cooldown so the host's first snapshot fires
  // immediately rather than waiting up to 50 ms.
  lastStateSentMs = 0;
  if (role === 'host') {
    // The joiner controls the 'enemy' side (their helicopter is the
    // chopper that starts at ENEMY_BASE_X). Their input packets arrive
    // here and get merged into that side's heli each frame.
    mpInputOff = onInput((p) => game.input('enemy', p));
  } else {
    // Joiner: every received snapshot is applied verbatim. We never
    // call game.tick on the joiner — the host owns the simulation.
    mpStateOff = onState((snap) => game.applySnapshot(snap));
  }
  // If the opposite peer disappears (closed window, lost network),
  // the remaining peer wins by forfeit. The alert + state.over flips
  // the gameover overlay on the next frame.
  mpPeerLeftOff = onPeerLeft(() => {
    if (!game) return;
    const myView = (role === 'joiner') ? 'enemy' : 'player';
    game.state.over = myView;
    game.state.alerts.push('Opponent disconnected');
  });
}

// Tear down multiplayer state (called when leaving a match cleanly —
// e.g. closing the chopper window mid-match). Defensive: each off()
// guards null so partial setup paths don't throw.
function endMatch() {
  if (mpInputOff)    { mpInputOff();    mpInputOff = null; }
  if (mpStateOff)    { mpStateOff();    mpStateOff = null; }
  if (mpPeerLeftOff) { mpPeerLeftOff(); mpPeerLeftOff = null; }
  leaveMatch();
  mp = null;
}
