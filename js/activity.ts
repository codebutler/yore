// Local "what is this user doing right now" broker. Apps publish their
// activity (Amp → music; the game observer here → game window open),
// Buzz presence subscribes and folds it into its broadcast payload.
//
// Decoupled both ways: Amp never imports Buzz, Buzz never
// imports Amp. No persistence — activity is ephemeral session state.

import { TOPIC_WINDOWS_CHANGED } from "./window-manager/index.ts";
import { APPS } from "./app-registry.ts";
import { on as busOn, property as busProperty } from "./bus.ts";
import { WINDOW_SEL } from "./window-manager/window-el.ts";

// Bus property holding the current activity snapshot. Subscribers get
// the full { music, game } object on each change.
export const TOPIC_ACTIVITY = "yore.activity";

interface Activity {
  music: { title: string } | null;
  game: { id: string; label: string } | null;
}

// bus.property's cell is untyped mid-conversion — retype it for this
// topic's payload shape.
export const activityProp = (
  busProperty as unknown as (
    topic: string,
    initial: Activity,
  ) => {
    get: () => Activity;
    set: (next: Activity) => void;
    on: (fn: (next: Activity, prev?: Activity) => void) => () => void;
  }
)(TOPIC_ACTIVITY, { music: null, game: null });

export function setMusic(track: { title: string } | null) {
  const cur = activityProp.get();
  activityProp.set({ ...cur, music: track || null });
}

export function clearMusic() {
  const cur = activityProp.get();
  if (cur.music === null) return;
  activityProp.set({ ...cur, music: null });
}

export function getActivity() {
  return activityProp.get();
}

// Game detection: any non-minimized window whose app entry sits in the
// 'game' or 'game-beta' listing categories. Includes the windowed game
// twins (snake-app etc.) and Egg — anything under /Apps/Games (+ /Beta).
// Fullscreen game wallpapers (kind:'game', category:'wallpaper') don't
// count: there's no window for them, and they're a different "mode".
function detectGame(): { id: string; label: string } | null {
  const wins = document.querySelectorAll(`${WINDOW_SEL}[app]:not(.minimized):not([data-closed])`);
  for (const w of wins) {
    const id = w.getAttribute("app");
    if (!id) continue;
    const entry = APPS[id as keyof typeof APPS] as
      | { label: string; kind?: string; category?: string }
      | undefined;
    const cat = entry && (entry.category || entry.kind);
    if (cat === "game" || cat === "game-beta") {
      return { id, label: entry!.label };
    }
  }
  return null;
}

function gamesEqual(
  a: { id: string; label?: string } | null,
  b: { id: string; label?: string } | null,
) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.id === b.id;
}

busOn(TOPIC_WINDOWS_CHANGED, () => {
  const cur = activityProp.get();
  const next = detectGame();
  if (gamesEqual(next, cur.game)) return;
  activityProp.set({ ...cur, game: next });
});
