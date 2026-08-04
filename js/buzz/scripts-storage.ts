// Buzz scripts disabled-list storage — backed by localStorage.
// Decoupled from the scripts registry so the registry stays DOM-free
// (localStorage is not nodom-legal). The app's index.ts provides this
// implementation when initializing the scripts subsystem.

export interface ScriptsStorage {
  getDisabled(): Set<unknown>;
  saveDisabled(set: Set<unknown>): void;
}

const DISABLED_KEY = "yore.buzz.disabledScripts";

export function createScriptsStorage(): ScriptsStorage {
  return {
    getDisabled(): Set<unknown> {
      try {
        return new Set(JSON.parse(localStorage.getItem(DISABLED_KEY) || "[]"));
      } catch {
        return new Set();
      }
    },
    saveDisabled(set: Set<unknown>): void {
      try {
        localStorage.setItem(DISABLED_KEY, JSON.stringify([...set]));
      } catch {
        /* ignore — Safari private mode, quota, etc. */
      }
    },
  };
}
