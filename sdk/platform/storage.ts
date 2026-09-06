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
export type StorageReadResult =
  | { readonly available: true; readonly value: string | null }
  | { readonly available: false; readonly value: null };

/** Read while preserving whether storage itself was unavailable. */
export function readLocalStorageResult(key: string): StorageReadResult {
  try {
    return { available: true, value: localStorage.getItem(key) };
  } catch {
    return { available: false, value: null };
  }
}

export function readLocalStorage(key: string): string | null {
  return readLocalStorageResult(key).value;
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

/** Remove all local values. Used only by explicit reset-to-first-run flows. */
export function clearLocalStorage(): void {
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
}

/** Read a value scoped to the current browser tab. */
export function readSessionStorage(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Persist a value for the current browser tab. */
export function writeSessionStorage(key: string, value: string): boolean {
  try {
    sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Remove one value scoped to the current browser tab. */
export function removeSessionStorage(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** Remove all values scoped to the current browser tab. */
export function clearSessionStorage(): void {
  try {
    sessionStorage.clear();
  } catch {
    /* ignore */
  }
}

/** Delete every browser database and key/value store for an explicit factory reset. */
export async function resetBrowserStorage(): Promise<void> {
  try {
    if (typeof indexedDB.databases === "function") {
      const databases = await indexedDB.databases();
      await Promise.all(
        databases.map((database) => {
          const name = database.name;
          if (!name) return Promise.resolve();
          return new Promise<void>((resolve) => {
            const request = indexedDB.deleteDatabase(name);
            request.onsuccess = request.onerror = request.onblocked = () => resolve();
          });
        }),
      );
    }
  } catch (error) {
    console.error("resetBrowserStorage: IndexedDB wipe failed", error);
  }
  clearLocalStorage();
  clearSessionStorage();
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

/** Read all stored values whose keys begin with `prefix`. The browser storage
 * enumeration stays behind this capability; callers receive a plain record. */
export function readLocalStoragePrefix(prefix: string): Record<string, string> {
  const values: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      const value = localStorage.getItem(key);
      if (value !== null) values[key] = value;
    }
  } catch {
    // Storage may be disabled or unavailable in private browsing.
  }
  return values;
}

/** Observe cross-document updates to one persisted key. */
export function onLocalStorageKeyChange(key: string, fn: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: StorageEvent): void => {
    if (event.key === key) fn();
  };
  window.addEventListener("storage", handler);
  return () => window.removeEventListener("storage", handler);
}
