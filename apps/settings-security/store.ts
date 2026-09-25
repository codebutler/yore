// Security settings store — the script-permissions map read/mutation
// (issue #66; hoisted out of settings-sharing when the panel got its own
// app). Headless-clean at module load: identity.ts does its IDB work
// lazily, so this stays importable under bun.

import { loadOrCreate, setPref } from "../../../sdk/system/identity.ts";
import { PERMISSIONS_PREF_KEY } from "../../../sdk/system/scripting/internal/permissions.ts";

export type PermValue = "always" | "never";
export type PermMap = Record<string, PermValue>;

// Read the persisted permission map out of identity prefs, shaped as the
// sorted row list the view renders.
export async function loadPermissions(): Promise<Array<{ appId: string; value: PermValue }>> {
  const prefs = (await loadOrCreate()).prefs as Record<string, unknown>;
  const map = (prefs[PERMISSIONS_PREF_KEY] || {}) as PermMap;
  return Object.keys(map)
    .sort()
    .map((appId) => ({ appId, value: map[appId] }));
}

// Persist one app's permission choice; "ask" forgets the saved choice.
export async function setPermission(appId: string, value: string): Promise<void> {
  const cur = {
    ...(((await loadOrCreate()).prefs as Record<string, unknown>)[PERMISSIONS_PREF_KEY] as
      | PermMap
      | undefined),
  };
  if (value === "ask") delete cur[appId];
  else cur[appId] = value as PermValue;
  await setPref(PERMISSIONS_PREF_KEY, cur);
}
