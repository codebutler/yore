// sdk/platform/storage.ts — the localStorage capability (#627 Phase 3).
//
// `localStorage` lives on `Window`, not the `webworker` lib
// tsconfig.nodom.json compiles program code against, so any js/apps/**,
// js/lib/**, or js/** module that wants durable key/value storage goes
// through this seam instead of naming `localStorage` itself (the no-DOM
// gate flags a direct reference with a plain "Cannot find name
// 'localStorage'"). Every call swallows a throw (Safari private browsing,
// quota exceeded, storage disabled) — the SAME try/catch-swallow posture
// every existing call site already used — so a caller never needs its own
// try/catch around the raw read/write.

/** Read a raw string value. Returns null both when the key is absent and
 *  when the read itself throws. */
export function readLocalStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Write a raw string value. Returns false (instead of throwing) on failure
 *  so a caller can react — e.g. log a warning — without its own try/catch. */
export function writeLocalStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Remove a key. Swallows any throw, same posture as the read/write above. */
export function removeLocalStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** Read a stored setting, or `null` when unset / storage is unavailable — the
 *  settings-shaped alias of `readLocalStorage`, for callers that think in
 *  "settings" rather than raw keys (atlas/groove/retro). */
export function readSetting(key: string): string | null {
  return readLocalStorage(key);
}

/** Persist a setting; a no-op when storage is unavailable or full — the
 *  settings-shaped alias of `writeLocalStorage` (whose boolean result a
 *  settings caller has no use for). */
export function writeSetting(key: string, value: string): void {
  writeLocalStorage(key, value);
}
