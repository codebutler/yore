/**
 * Keeps a script's own values between runs: small settings, a high score, recent files.
 *
 * Values are any JSON value (a String, Num, Bool, null, List or Map of
 * them), stored per app name so two programs never clash. They live in this
 * browser: they survive a reload, not a new browser.
 *
 * @example
 * ```wren
 * import "system/prefs" for Prefs
 * var runs = Prefs.get("counter", "runs")
 * if (runs == null) runs = 0
 * Prefs.set("counter", "runs", runs + 1)
 * System.print(Prefs.keys("counter")) //> [runs]
 * ```
 *
 * @example
 * ```ts
 * import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
 * const runs = getAppValue("counter", "runs");
 * setAppValue("counter", "runs", typeof runs === "number" ? runs + 1 : 1);
 * ```
 *
 * @wren-service
 */

import {
  readLocalStorage,
  readLocalStoragePrefix,
  removeLocalStorage,
  writeLocalStorage,
} from "../platform/storage.ts";
import type { JsonValue } from "../std/json-value.ts";
import { parse, stringify } from "../std/json.ts";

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

// ── Per-app values ───────────────────────────────────────────────────
// One key per value under `yore.app.<app>.<key>`, JSON-encoded, so an app's
// values never collide with another's or with the desktop's own settings.

const appKey = (app: string, key: string) => `yore.app.${app}.${key}`;

/**
 * The value stored under key for app, or null when there is none.
 *
 * @example
 * ```wren
 * import "system/prefs" for Prefs
 * System.print(Prefs.get("demo", "missing")) //> null
 * ```
 *
 * @example
 * ```ts
 * import { getAppValue } from "../../sdk/system/prefs.ts";
 * const theme = getAppValue("demo", "theme") ?? "classic";
 * ```
 *
 * @wren-name get
 */
export function getAppValue(app: string, key: string): JsonValue | null {
  const raw = safeGet(appKey(app, key));
  if (raw === null) return null;
  try {
    return parse(raw);
  } catch {
    return null;
  }
}

/**
 * Stores value under key for app, replacing what was there.
 *
 * @example
 * ```wren
 * import "system/prefs" for Prefs
 * Prefs.set("demo", "best", {"score": 42, "name": "Ada"})
 * System.print(Prefs.get("demo", "best")["score"]) //> 42
 * ```
 *
 * @example
 * ```ts
 * import { setAppValue } from "../../sdk/system/prefs.ts";
 * setAppValue("demo", "best", { score: 42, name: "Ada" });
 * ```
 *
 * @wren-name set
 */
export function setAppValue(app: string, key: string, value: JsonValue): void {
  safeSet(appKey(app, key), stringify(value));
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
 * import "system/prefs" for Prefs
 * Prefs.set("demo2", "b", 1)
 * Prefs.set("demo2", "a", 2)
 * System.print(Prefs.keys("demo2")) //> [a, b]
 * ```
 *
 * @example
 * ```ts
 * import { appValueKeys, removeAppValue } from "../../sdk/system/prefs.ts";
 * for (const key of appValueKeys("demo")) removeAppValue("demo", key);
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
