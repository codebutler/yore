/**
 * Keeps a script's own values between runs: small settings, a high score, recent files.
 *
 * Values are any JSON value (a String, Num, Bool, null, List or Map of
 * them), stored per app name so two programs never clash. They live in this
 * browser: they survive a reload, not a new browser.
 *
 * @example
 * ```wren
 * import "app-state" for Storage
 * var runs = Storage.get("counter", "runs")
 * if (runs == null) runs = 0
 * Storage.set("counter", "runs", runs + 1)
 * System.print(Storage.keys("counter")) //> [runs]
 * ```
 *
 * @wren-service Storage
 */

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
  readLocalStoragePrefix,
  removeLocalStorage,
  writeLocalStorage,
} from "../sdk/platform/storage.ts";
import type { JsonValue } from "./json-value.ts";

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

/** The typed localStorage accessors apps use.
 *  @wren-hidden a TypeScript object of helpers; scripts use get/set/remove/keys */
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

// ── Per-app values (scripts' Storage) ─────────────────────────────────
// One key per value under `yore.app.<app>.<key>`, JSON-encoded, so an app's
// values never collide with another's or with the desktop's own settings.

const appKey = (app: string, key: string) => `yore.app.${app}.${key}`;

/**
 * The value stored under key for app, or null when there is none.
 *
 * @example
 * ```wren
 * import "app-state" for Storage
 * System.print(Storage.get("demo", "missing")) //> null
 * ```
 *
 * @wren-name get
 */
export function getAppValue(app: string, key: string): JsonValue | null {
  const raw = safeGet(appKey(app, key));
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return null;
  }
}

/**
 * Stores value under key for app, replacing what was there.
 *
 * @example
 * ```wren
 * import "app-state" for Storage
 * Storage.set("demo", "best", {"score": 42, "name": "Ada"})
 * System.print(Storage.get("demo", "best")["score"]) //> 42
 * ```
 *
 * @wren-name set
 */
export function setAppValue(app: string, key: string, value: JsonValue): void {
  safeSet(appKey(app, key), JSON.stringify(value));
}

/**
 * Forgets the value stored under key for app.
 *
 * @wren-name remove
 */
export function removeAppValue(app: string, key: string): void {
  safeRemove(appKey(app, key));
}

/**
 * The keys app has stored values under, sorted.
 *
 * @example
 * ```wren
 * import "app-state" for Storage
 * Storage.set("demo2", "b", 1)
 * Storage.set("demo2", "a", 2)
 * System.print(Storage.keys("demo2")) //> [a, b]
 * ```
 *
 * @wren-name keys
 */
export function appValueKeys(app: string): string[] {
  const prefix = appKey(app, "");
  return Object.keys(readLocalStoragePrefix(prefix))
    .map((k) => k.slice(prefix.length))
    .sort();
}
