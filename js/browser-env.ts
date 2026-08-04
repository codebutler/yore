// browser-env.ts — the loose DOM seam for the handful of globals a no-DOM
// (es2022+webworker) compilation genuinely cannot type: `localStorage` and
// `window` itself have no WorkerGlobalScope equivalent (unlike `navigator`/
// `performance`/`requestAnimationFrame`/`PerformanceObserver`, which the
// webworker lib declares standalone and so stay legal in a nodom file).
// Lives outside js/apps/ so scripts/check-app-nodom.mjs's per-app filter
// never sees it — the same "loose js/ seam" posture js/audio.js already
// uses for AudioContext/GainNode (#627/#807). Internals' sys-driver.ts is
// the only caller today; kept here (not sdk/platform/) because this is a
// plain system-value bridge, not a UI/event primitive.

/** Every localStorage key, sorted. */
export function readAllKeys(): string[] {
  const ls = localStorage;
  const keys: string[] = [];
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (k != null) keys.push(k);
  }
  return keys.sort();
}

export function getItem(key: string): string | null {
  return localStorage.getItem(key);
}

export function setItem(key: string, value: string): void {
  localStorage.setItem(key, value);
}

export function removeItem(key: string): void {
  localStorage.removeItem(key);
}

/** Fires on any localStorage mutation (including from other tabs/windows). */
export function onStorageChange(fn: () => void): () => void {
  window.addEventListener("storage", fn);
  return () => window.removeEventListener("storage", fn);
}

/** Fires when the browser's online/offline status flips. */
export function onWindowNetworkEvents(fn: () => void): () => void {
  window.addEventListener("online", fn);
  window.addEventListener("offline", fn);
  return () => {
    window.removeEventListener("online", fn);
    window.removeEventListener("offline", fn);
  };
}
