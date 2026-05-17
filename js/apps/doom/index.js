// DOOM — chocolate-doom (cloudflare/doom-wasm) running in a cb-window.
// engine.js owns the wasm; net.js owns Trystero + the WebSocket
// polyfill; this module owns the window lifecycle and decides what mode
// the engine boots in.
//
// Three boot modes:
//   - 'sp'   (single-player; default if show() runs without a netplay call)
//   - 'host' (via hostMatch(): launches -server -wss <stub>, this peer
//             is both the chocolate-doom server (UID=1) and the
//             Trystero "router" peer that dispatches packets to clients)
//   - 'join' (via joinMatch(): launches -connect 1 -wss <stub>, this
//             peer's polyfill forwards everything to the router peer)
//
// The wasm can only boot ONCE per page load — the wasm runtime isn't
// re-instantiable in-place (see engine.js comments). So whichever mode
// fires first wins; subsequent calls warn and no-op.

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

// Mode lock — first caller wins. null until something boots.
let bootMode = null;        // 'sp' | 'host' | 'join'
let bootStarted = false;

export async function show() {
  await ensureMounted();
  showWindowGroup(doomWin());
  // Default: if nothing else has claimed the engine, start single-player.
  if (!bootStarted) {
    bootEngineWhenReady('sp').catch((err) => {
      console.warn('[doom] engine boot failed:', err);
    });
  }
  // If the user previously closed DOOM, the engine kept ticking in the
  // background with audio suspended. Resume audio now that they want it
  // back. No-op if the engine never booted or audio is already running.
  try {
    const { resumeEngine } = await import('./engine.js');
    resumeEngine();
  } catch { /* engine not loaded yet; first boot will start audio fresh */ }
}

export function hide() {
  const w = doomWin();
  if (w) hideWindowGroup(w);
}

export async function quit() {
  // Registry's close-tracker fires this when the last DOOM window goes
  // away. The wasm can't actually be torn down (see comment block atop
  // engine.js' shutdownEngine), but we silence audio so the closed-but-
  // -alive game isn't audible. The next show() will resume the audio.
  //
  // We DON'T null out mountPromise: keeping it lets a re-launch reuse
  // the same window + already-booted engine, dodging the conflict that
  // would arise from re-instantiating the wasm in the same page.
  try {
    const { shutdownEngine } = await import('./engine.js');
    shutdownEngine();
  } catch (e) {
    console.warn('[doom] quit teardown failed:', e);
  }
}

// ── Netplay entry points (Phase D's lobby UI calls these) ─────────────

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

function randomMatchId() {
  return Math.random().toString(36).slice(2, 10);
}

// Dev hooks — Phase D's lobby UI will call hostMatch/joinMatch via the
// module export. Exposing on window too so they can be triggered from
// devtools for testing without UI.
if (typeof window !== 'undefined') {
  window.doomHost = (matchId) => hostMatch(matchId);
  window.doomJoin = (matchId, routerPubkey) => joinMatch(matchId, routerPubkey);
}

async function mount() {
  const win = await mountApp({
    app: 'doom',
    title: 'DOOM',
    group: 'doom',
    groupLead: true,
    minWidth: 420,
    minHeight: 340,
    body: () => loadTemplate('js/apps/doom/template.html', 'tpl-doom'),
  });
  // DOOM launches with `-2` + aspect-correction → 640×480 SDL window.
  // cb-window has 1px borders on three sides + 1px bottom border on
  // cb-body, plus a 20px titlebar (see css/cb-window.css). Sum:
  //   width  = 640 (stage) + 1 (left) + 1 (right) = 642
  //   height = 480 (stage) + 20 (titlebar) + 1 (top) + 1 (cb-body bottom) = 502
  // Content area lands at exactly 640×480 with zero slack.
  win.style.width = '642px';
  win.style.height = '502px';
  // Note: bootEngineWhenReady is NOT called here. show() picks the
  // boot mode (single-player by default, or whatever hostMatch /
  // joinMatch claimed first).
  return win;
}

async function bootEngineWhenReady(mode) {
  if (bootStarted) return;
  bootStarted = true;
  bootMode = mode;

  await ensureMounted();
  const win    = doomWin();
  const stage  = win?.querySelector('.doom-stage');
  const canvas = win?.querySelector('.doom-canvas');
  if (!stage || !canvas) { bootStarted = false; bootMode = null; return; }

  // Probe the vendor dir before importing engine.js so a missing wasm
  // doesn't show up as a hard import error — the placeholder is the
  // user-facing signal.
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
}
