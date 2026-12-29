// Whether the user has a screen reader on, where it is the desktop that runs
// one (Linux: Orca). Settings and a shortcut switch it, the desktop follows.
// Elsewhere it is the system's own (VoiceOver, a browser's), and nothing here
// is asked. TypeScript only: no Wren service.
import { systemPreference } from "../platform/system-preferences.ts";
import { onLocalStorageKeyChange } from "../platform/storage.ts";
import { storage } from "./prefs/app-state.ts";

const KEY = systemPreference("yore.screen-reader");

export function screenReaderOn(): boolean {
  return storage.get(KEY) === "on";
}

export function setScreenReader(on: boolean): void {
  if (on) storage.set(KEY, "on");
  else storage.remove(KEY);
}

export function onScreenReaderChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(KEY, fn);
}
