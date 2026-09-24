// Type-safe wrapper around localStorage. Replaces the scatter of raw
// localStorage.getItem / parseInt / try-catch / default-value boilerplate
// across every app. Each accessor takes a defaultValue, returns the
// correct type, and silently no-ops on quota / private-mode failures.
//
//   storage.getBool('yore-muted');                 // false if absent
//   storage.getNumber('yore-volume', 0.8);         // 0.8 if absent
//   storage.getJson('yore-hybrid-channels:f', []); // [] if absent
//   storage.setBool('yore-muted', true);
//
// We don't auto-namespace (yore-foo-bar etc.) — the codebase already uses
// flat yore-* keys consistently and changing them would invalidate the
// user's saved state for no clear win.

import { PetRecord } from "./apps/egg/graveyard";
import { EggState } from "./apps/egg/state";
import { GrooveState } from "./apps/groove/store";
import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../sdk/platform/storage.ts";

function safeGet(k: string) {
  try {
    return readLocalStorage(k);
  } catch {
    return null;
  }
}
function safeSet(k: string, v: string) {
  try {
    writeLocalStorage(k, v);
  } catch {
    /* quota / private mode */
  }
}
function safeRemove(k: string) {
  try {
    removeLocalStorage(k);
  } catch {}
}

/** The typed localStorage accessors apps use (desktop and app settings
 *  under their own flat keys). Scripts keep their values with Prefs
 *  (js/prefs.ts). */
export const storage = {
  // Raw string accessors — return defaultValue if the key is absent.
  get(key: string, defaultValue = null) {
    const v = safeGet(key);
    return v === null ? defaultValue : v;
  },
  set(key: string, value: string) {
    safeSet(key, String(value));
  },
  remove(key: string) {
    safeRemove(key);
  },

  // Boolean — stored as '1' / '0' for compactness; '0' / '' / 'false' all
  // read as false so legacy data round-trips cleanly.
  getBool(key: string, defaultValue = false) {
    const v = safeGet(key);
    if (v === null) return defaultValue;
    return v === "1" || v === "true";
  },
  setBool(key: string, value: boolean) {
    safeSet(key, value ? "1" : "0");
  },

  // Number — defaults if absent or unparseable.
  getNumber(key: string, defaultValue = 0) {
    const v = safeGet(key);
    if (v === null) return defaultValue;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : defaultValue;
  },
  setNumber(key: string, value: number) {
    safeSet(key, String(value));
  },

  // JSON — defaults if absent or malformed.
  getJson(key: string, defaultValue = null) {
    const v = safeGet(key);
    if (v === null) return defaultValue;
    try {
      return JSON.parse(v);
    } catch {
      return defaultValue;
    }
  },
  setJson(key: string, value: GrooveState | number[] | EggState | PetRecord[]) {
    safeSet(key, JSON.stringify(value));
  },
};
