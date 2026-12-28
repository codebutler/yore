// state-store.ts — persistence for Tailscale's ipn.StateStore key/value map.
// Stored under a single system preference so it follows Yore's per-user profile
// isolation and stays headless-safe under bun test.

import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../../../platform/storage.ts";
import { systemPreference } from "../../../../platform/system-preferences.ts";

const STATE_STORE_KEY = systemPreference("yore.vnet.tailscale.state");

export function loadTailscaleStateStore(): Record<string, string> {
  try {
    const raw = readLocalStorage(STATE_STORE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeTailscaleStateEntry(key: string, value: string): void {
  try {
    const current = loadTailscaleStateStore();
    current[key] = value;
    writeLocalStorage(STATE_STORE_KEY, JSON.stringify(current));
  } catch {
    // Storage unavailable; session remains functional in memory.
  }
}

export function clearTailscaleStateStore(): void {
  try {
    removeLocalStorage(STATE_STORE_KEY);
  } catch {
    // Storage unavailable.
  }
}
