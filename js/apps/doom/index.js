// DOOM — chocolate-doom (cloudflare/doom-wasm) running in a cb-window,
// with a Trystero-based lobby strip for peer discovery and (eventually)
// lockstep deathmatch. This module owns the window lifecycle; the engine
// wrapper (./engine.js) owns the wasm; ./net.js owns the Trystero rooms;
// ./lobby-view.js owns the UI strip below the canvas.
//
// Today this is Phase A scaffolding — the window mounts and shows a
// placeholder until the wasm artifacts land under vendor/doom/. See
// vendor/doom/README.md for what to drop in.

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

export async function show() {
  await ensureMounted();
  showWindowGroup(doomWin());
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

  // Try to boot the engine. If artifacts aren't vendored yet, leave the
  // placeholder up — no error toast, the placeholder text explains.
  bootEngineWhenReady(win).catch((err) => {
    console.warn('[doom] engine boot failed:', err);
  });

  return win;
}

async function bootEngineWhenReady(win) {
  // Probe the vendor directory before importing the engine module so a
  // missing wasm doesn't show up as a hard import error — the placeholder
  // is the user-facing signal.
  let probe;
  try {
    probe = await fetch('vendor/doom/doom.wasm', { method: 'HEAD' });
  } catch {
    return; // network failure → keep placeholder
  }
  if (!probe.ok) return;

  const stage  = win.querySelector('.doom-stage');
  const canvas = win.querySelector('.doom-canvas');
  if (!stage || !canvas) return;

  const { bootEngine } = await import('./engine.js');
  await bootEngine({ canvas, stage });
  stage.setAttribute('data-engine', 'ready');
}
