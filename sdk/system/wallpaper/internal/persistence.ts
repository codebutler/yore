// Wallpaper persistence: remember the user's pick across reloads. The
// chosen wallpaper id lives in localStorage under 'yore.wallpaper'.
//
// 'None' / null clears. Picking a new wallpaper auto-stops whatever was
// running (mutual exclusion in startApp handles that already).

import { storage } from "../../prefs/app-state.ts";
import { startApp, stopApp, isAppActive, APPS } from "../../apps.ts";
import { screensaverActive } from "../../screensaver/internal/active.ts";

const KEY = "yore.wallpaper";

export function getWallpaper() {
  return storage.get(KEY, null);
}

// Anything in the wallpaper category can be set — that includes
// kind:'wallpaper' (ambient or interactive) and kind:'game' with
// category:'wallpaper' (other toy games as live backgrounds).
function isWallpaperEligible(id: string) {
  const e = (APPS as Record<string, { category?: string; kind?: string } | undefined>)[id];
  if (!e) return false;
  return (e.category || e.kind) === "wallpaper";
}

export async function setWallpaper(id: string | null) {
  if (id == null) {
    // Clear.
    const cur = storage.get(KEY, null);
    if (cur) stopApp(cur);
    storage.remove(KEY);
    stopWallpaperObserver();
    return;
  }
  if (!isWallpaperEligible(id)) return;
  storage.set(KEY, id);
  await startApp(id);
  startActiveCheck();
}

// Called at boot from initDesktop(). No-op if no saved wallpaper.
export async function restoreWallpaper() {
  const id = getWallpaper();
  if (!id) return;
  if (!isWallpaperEligible(id)) {
    storage.remove(KEY); // stale registry entry
    return;
  }
  try {
    await startApp(id);
  } catch (e) {
    console.error("[wallpaper] restore failed:", e);
  }
  startActiveCheck();
}

// Watch the persisted wallpaper's `isAppActive` state. If it goes
// inactive by any path the persistence layer can't see — ESC inside
// the game, menu-toggle off, mutual-exclusion eviction by a non-
// persisted launchApp() — clear storage so a reload doesn't bring
// the wallpaper back. Polling at 500ms is below the noise floor of
// the desktop's other activity; no extra rAF or event plumbing.
let watcherInterval: ReturnType<typeof setInterval> | null = null;
let saverPlayed = false;

function startActiveCheck() {
  if (watcherInterval) return;
  watcherInterval = setInterval(() => {
    const id = storage.get(KEY, null);
    if (!id) {
      stopWallpaperObserver();
      return;
    }
    // A saver takes its place while it plays, and gives it back.
    if (screensaverActive.get()) {
      saverPlayed = true;
      return;
    }
    if (saverPlayed) {
      saverPlayed = false;
      if (!isAppActive(id)) void restoreWallpaper();
      return;
    }
    if (!isAppActive(id)) {
      storage.remove(KEY);
      stopWallpaperObserver();
    }
  }, 500);
}

export function stopWallpaperObserver() {
  if (watcherInterval) {
    clearInterval(watcherInterval);
    watcherInterval = null;
  }
}
