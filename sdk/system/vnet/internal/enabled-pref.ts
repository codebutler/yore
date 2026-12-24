// Whether the user wants the virtual network up. A module of its own: the
// desktop asks at its start, before the network's own code is needed. It is on
// by default: an unset key was never toggled, only an explicit "0" is off.
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { systemPreference } from "../../../platform/system-preferences.ts";

const ENABLED_KEY = systemPreference("yore.vnet.enabled");

export function loadEnabledPref(): boolean {
  try {
    return readLocalStorage(ENABLED_KEY) !== "0";
  } catch {
    return true;
  }
}

export function persistEnabled(on: boolean): void {
  try {
    writeLocalStorage(ENABLED_KEY, on ? "1" : "0");
  } catch {}
}
