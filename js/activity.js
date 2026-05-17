// Local "what is this user doing right now" broker. Apps publish their
// activity (Player → music; the game observer here → game window open),
// Buddies presence subscribes and folds it into its broadcast payload.
//
// Decoupled both ways: Player never imports Buddies, Buddies never
// imports Player. No persistence — activity is ephemeral session state.

import { onWindowsChange } from './window-manager/index.js';
import { APPS } from './app-registry.js';

let music = null;     // { title: 'Artist · Title' } | null
let game = null;      // { id, label } | null
const listeners = new Set();

export function setMusic(track) {
  music = track || null;
  emit();
}

export function clearMusic() {
  if (music === null) return;
  music = null;
  emit();
}

export function getActivity() {
  return { music, game };
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) {
    try { fn(getActivity()); } catch (e) { console.error('[activity] listener:', e); }
  }
}

// Game detection: any non-minimized window whose app entry sits in the
// 'game' listing category. Includes the windowed game twins (snake-app
// etc.), Cards, and Egg — anything that surfaces under /Apps/Games.
// Fullscreen game wallpapers (kind:'game', category:'wallpaper') don't
// count: there's no window for them, and they're a different "mode".
function detectGame() {
  const wins = document.querySelectorAll('cb-window[app]:not(.minimized):not([data-closed])');
  for (const w of wins) {
    const id = w.getAttribute('app');
    const entry = APPS[id];
    if (entry && (entry.category || entry.kind) === 'game') {
      return { id, label: entry.label };
    }
  }
  return null;
}

function gamesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.id === b.id;
}

onWindowsChange(() => {
  const next = detectGame();
  if (gamesEqual(next, game)) return;
  game = next;
  emit();
});
