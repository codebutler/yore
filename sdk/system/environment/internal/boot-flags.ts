// Automation / headed-session guards for boot chrome. Leaf module — no
// VFS/DOM at import. `env` is for bun tests; omitted at runtime, the
// functions read location / localStorage / navigator.
//
// Two independent switches, same shape:
//
//  `?welcome=0`  — skip /Home/Library/Startup (Tip of the Day + welcome
//                  sticky). Consulted by runStartupItems().
//  `?saver=0`    — do not let a screensaver take over the screen. Blocks
//                  idle-fire AND lockScreen / activateSaver / previewSaver.
//                  The old idle-only guard is why `?saver=0` looked broken:
//                  anything other than the timer (Lock, a Startup alias to
//                  a saver, Settings → Preview) still painted the takeover.
//
// Both also auto-suppress under `navigator.webdriver`, and both have a
// `?=1` / localStorage force hatch so a test can exercise the real chrome.
// An explicit `=0` always wins. Agents pass both on every URL unless they
// are deliberately testing that chrome — see CLAUDE.md.

import { isAutomatedBrowser, pageSearch } from "../../../platform/lifecycle.ts";
import { readLocalStorage } from "../../../platform/storage.ts";

export type BootFlagEnv = {
  search?: string;
  storage?: { getItem(key: string): string | null };
  webdriver?: boolean;
};

function searchOf(env?: BootFlagEnv): string {
  return env?.search ?? pageSearch();
}

function getItem(env: BootFlagEnv | undefined, key: string): string | null {
  if (env?.storage) return env.storage.getItem(key);
  try {
    return readLocalStorage(key);
  } catch {
    return null;
  }
}

function isWebdriver(env?: BootFlagEnv): boolean {
  return env?.webdriver ?? isAutomatedBrowser();
}

function flagOff(params: URLSearchParams, name: string): boolean {
  // getAll, not get: an explicit `name=0` disables even if a `name=1` also
  // appears earlier in the query string (the off switch always wins).
  return params.getAll(name).includes("0");
}

export function welcomeSuppressed(env?: BootFlagEnv): boolean {
  try {
    const params = new URLSearchParams(searchOf(env));
    if (flagOff(params, "welcome")) return true;
    if (getItem(env, "yore.welcome.disabled") === "1") return true;
    if (getItem(env, "yore.tips.disabled") === "1") return true;
    if (!isWebdriver(env)) return false;
    if (params.get("welcome") === "1") return false;
    if (getItem(env, "yore.welcome.force") === "1") return false;
    return true;
  } catch {
    return false;
  }
}

/** `?neighborsDemo=1` or localStorage["yore.neighbors.demoSource"]="1": put
 *  the demo hosts (in-memory classic Macs that need sign-in) under
 *  /Neighbors, for driving and screenshotting the connect flow. Off unless
 *  asked for; `?neighborsDemo=0` wins. */
export function neighborsDemoEnabled(env?: BootFlagEnv): boolean {
  try {
    const params = new URLSearchParams(searchOf(env));
    if (flagOff(params, "neighborsDemo")) return false;
    if (params.get("neighborsDemo") === "1") return true;
    return getItem(env, "yore.neighbors.demoSource") === "1";
  } catch {
    return false;
  }
}

// Explicit opt-out only (`?saver=0` / yore.saver.disabled). Used to hard-block
// every takeover path — idle, Lock, Preview, double-click. Webdriver alone
// does NOT set this: Playwright still needs previewSaver() for the
// screensaver settings scene.
export function saverOptedOut(env?: BootFlagEnv): boolean {
  try {
    const params = new URLSearchParams(searchOf(env));
    if (flagOff(params, "saver")) return true;
    if (getItem(env, "yore.saver.disabled") === "1") return true;
    return false;
  } catch {
    return false;
  }
}

// Idle-timer guard. Opt-out OR webdriver (unless ?saver=1 / forceIdle).
export function saverIdleSuppressed(env?: BootFlagEnv): boolean {
  try {
    if (saverOptedOut(env)) return true;
    if (!isWebdriver(env)) return false;
    const params = new URLSearchParams(searchOf(env));
    if (params.get("saver") === "1") return false;
    if (getItem(env, "yore.saver.forceIdle") === "1") return false;
    return true;
  } catch {
    return false;
  }
}

/** Which renderer the browser desktop boots on. `?renderer=skia` draws the
 *  whole desktop into one CanvasKit canvas, the same Skia realization the
 *  native host uses; anything else is the DOM renderer. A development and
 *  parity tool, not a user setting, so it is read from the URL only. */
export function desktopRendererChoice(env?: BootFlagEnv): "dom" | "skia" {
  return new URLSearchParams(searchOf(env)).get("renderer") === "skia" ? "skia" : "dom";
}
