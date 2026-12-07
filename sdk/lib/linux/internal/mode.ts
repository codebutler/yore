// Linux engine preference. An explicit saved choice wins.
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import type { NixWasmMode } from "../../../system/packages/internal/linux-baseline-manifest.ts";

export type LinuxEngineChoice = "debian" | "mmu" | "nommu";
export type { NixWasmMode };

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

export function normalizeLinuxMode(value: unknown): LinuxEngineChoice {
  return value === "mmu" || value === "nommu" ? value : "debian";
}

export function loadLinuxMode(storage: ModeStorage = platformStorage): LinuxEngineChoice {
  try {
    return normalizeLinuxMode(storage.getItem(MODE_KEY));
  } catch {
    return "debian";
  }
}

export function saveLinuxMode(
  mode: LinuxEngineChoice,
  storage: ModeStorage = platformStorage,
): void {
  try {
    storage.setItem(MODE_KEY, mode);
  } catch {
    // Private mode/quota failures leave the in-memory selection usable for the
    // current app instance; it simply falls back to Debian after reload.
  }
}

export function linuxModeLabel(mode: LinuxEngineChoice): string {
  if (mode === "debian") return "Debian";
  return mode === "mmu" ? "MMU" : "NOMMU";
}
