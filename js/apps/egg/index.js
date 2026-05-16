// Tamagotchi window: mounts the LCD device, wires the A/B/C buttons +
// keyboard, runs a per-window rAF loop for sprite animation. The sim and
// alerts run independently from the window — they start at eager-mount
// time so the pet keeps decaying / beeping whether or not the window is
// open.
//
// Two paths can show/hide the window:
//   1. Start menu / desktop alias → launchApp → show/hideTamagotchi.
//   2. Task button click → window-actions restore/minimize → toggles
//      the .minimized class directly, no app code called.
//   3. Tray icon click → showTamagotchi() (handler registered below).
// The MutationObserver on cb-window's class attribute covers (2) so the
// render loop starts/stops correctly across all three paths.

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { activateWindow } from '../../windows.js';
import { isTextInput } from '../../keyboard.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { hasState, newEggState, setState, getState } from './state.js';
import { ensureSimRunning, runTickNow } from './sim.js';
import { drawLCD, startRenderLoop, stopRenderLoop } from './render.js';
import { handleButton } from './menu.js';
import { startAlerts } from './alerts.js';
import { add as addTray } from '../../taskbar/tray.js';

let win = null;
let canvas = null;
let mountPromise = null;

export function isTamagotchiVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

export function ensureMounted() {
  if (!mountPromise) mountPromise = initTamagotchi();
  return mountPromise;
}

export async function showTamagotchi() {
  await ensureMounted();
  showWindowGroup(win);
  // MutationObserver in initTamagotchi will start the render loop when
  // the .minimized class flips, but the observer hasn't fired yet — call
  // runTickNow here so the state is fresh before the first paint.
  runTickNow();
}

export function hideTamagotchi() {
  if (win) hideWindowGroup(win);
}

function onButton(label) {
  activateWindow(win);
  handleButton(label);
  if (canvas) drawLCD(canvas, getState());
}

function onKey(e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  const k = e.key;
  if (k === 'a' || k === 'A' || k === 'ArrowLeft')  { onButton('A'); return true; }
  if (k === 'b' || k === 'B' || k === 'Enter')      { onButton('B'); return true; }
  if (k === 'c' || k === 'C' || k === 'Escape' || k === 'ArrowRight') {
    onButton('C'); return true;
  }
  return false;
}

export async function initTamagotchi() {
  win = await mountApp({
    title: 'Tamagotchi',
    minimized: true,
    noResize: true,
    noMaximize: true,
    noTaskButton: true,  // tray-only — minimize FLIPs to the tray icon
    trayId: 'tamagotchi',
    body: () => loadTemplate('templates/tamagotchi.html', 'tpl-tamagotchi'),
  });

  canvas = win.querySelector('#tama-lcd');

  win.querySelectorAll('.tama-btn').forEach(btn => {
    btn.addEventListener('click', () => onButton(btn.dataset.btn));
  });
  win.setKeyHandler(onKey);

  // Seed an egg the first time the page is ever loaded. From this point
  // on the pet exists whether or not the user has opened the window.
  if (!hasState()) setState(newEggState(Date.now()));

  // Register a persistent system-tray icon. Click toggles the window —
  // open if hidden/minimized, minimize if currently visible. Mirrors
  // task-button click semantics for an app that has no task button.
  addTray({
    id: 'tamagotchi',
    label: 'Tamagotchi',
    icon: 'px-bug',
    onClick: async () => {
      const { minimizeWindow, restoreWindow } = await import('../../window-actions.js');
      if (!win) { showTamagotchi(); return; }
      const minimized = win.classList.contains('minimized');
      const closed = !!win.dataset.closed;
      const active = win.classList.contains('active');
      if (closed || minimized) {
        if (closed) showTamagotchi();
        else restoreWindow(win);
      } else if (active) {
        minimizeWindow(win);
      } else {
        showTamagotchi();
      }
    },
  });

  // Bring the simulation + alerts online immediately. They run in the
  // background regardless of window visibility — the LCD just visualizes
  // what's already happening.
  ensureSimRunning();
  startAlerts();
  runTickNow();

  // Start/stop the rAF render loop based on window visibility. Both the
  // dock-icon restore path and the menu-driven show path mutate the
  // `minimized` class; this observer is the single source of truth that
  // converts those class changes into render-loop state.
  const obs = new MutationObserver(() => {
    if (isTamagotchiVisible()) startRenderLoop(canvas);
    else stopRenderLoop();
  });
  obs.observe(win, { attributes: true, attributeFilter: ['class'] });
  if (isTamagotchiVisible()) startRenderLoop(canvas);
}
