// gecko-flag.ts — Surf's experimental Gecko engine flag (#875).
// Leaf: only app-state storage. Safe under bun test (no net-web/keyboard).

import { storage } from "../../../sdk/system/prefs/app-state.ts";

export const GECKO_FLAG_KEY = "yore.surf.gecko";

export function isGeckoEnabled(): boolean {
  return storage.getBool(GECKO_FLAG_KEY, false);
}

export function setGeckoEnabled(on: boolean): void {
  storage.setBool(GECKO_FLAG_KEY, on);
}

export function isAboutFlags(url: string): boolean {
  return /^about:flags\b/i.test(String(url || "").trim());
}

/** Parse about:flags?gecko=0|1 → action. */
export function aboutFlagsAction(url: string): "show" | "enable" | "disable" {
  const q = String(url || "").toLowerCase();
  if (/[?&]gecko=1\b/.test(q)) return "enable";
  if (/[?&]gecko=0\b/.test(q)) return "disable";
  return "show";
}
