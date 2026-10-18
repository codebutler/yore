// Linux process-model preference. NOMMU is the conservative default while the
// software-MMU path receives more field testing; an explicit saved choice wins.
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

export type LinuxMode = "mmu" | "nommu";

const MODE_KEY = "yore.linux.mode";

interface ModeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const platformStorage: ModeStorage = {
  getItem: readLocalStorage,
  setItem: (key, value) => {
    writeLocalStorage(key, value);
  },
};

export function normalizeLinuxMode(value: unknown): LinuxMode {
  return value === "mmu" ? "mmu" : "nommu";
}

export function loadLinuxMode(storage: ModeStorage = platformStorage): LinuxMode {
  try {
    return normalizeLinuxMode(storage.getItem(MODE_KEY));
  } catch {
    return "nommu";
  }
}

export function saveLinuxMode(mode: LinuxMode, storage: ModeStorage = platformStorage): void {
  try {
    storage.setItem(MODE_KEY, mode);
  } catch {
    // Private mode/quota failures leave the in-memory selection usable for the
    // current app instance; it simply falls back to NOMMU after reload.
  }
}

export function linuxModeLabel(mode: LinuxMode): string {
  return mode === "mmu" ? "MMU" : "NOMMU";
}
