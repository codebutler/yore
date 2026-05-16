// Wallpaper persistence: remember the user's pick across reloads. The
// chosen wallpaper id lives in localStorage under 'cb.wallpaper'.
//
// 'None' / null clears. Picking a new wallpaper auto-stops whatever was
// running (mutual exclusion in startApp handles that already).

import { storage } from '../app-state.js';
import { startApp, stopApp, APPS } from '../app-registry.js';

const KEY = 'cb.wallpaper';

export function getWallpaper() {
  return storage.get(KEY, null);
}

export async function setWallpaper(id) {
  if (id == null) {
    // Clear.
    const cur = storage.get(KEY, null);
    if (cur) stopApp(cur);
    storage.remove(KEY);
    return;
  }
  if (!APPS[id] || APPS[id].kind !== 'wallpaper') return;
  storage.set(KEY, id);
  await startApp(id);
}

// Called at boot from initDesktop(). No-op if no saved wallpaper.
export async function restoreWallpaper() {
  const id = getWallpaper();
  if (!id) return;
  if (!APPS[id] || APPS[id].kind !== 'wallpaper') {
    storage.remove(KEY);  // stale registry entry
    return;
  }
  try { await startApp(id); } catch (e) { console.error('[wallpaper] restore failed:', e); }
}
