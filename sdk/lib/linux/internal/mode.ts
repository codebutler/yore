// Linux process-model preference. NOMMU is the conservative default while the
// software-MMU path receives more field testing; an explicit saved choice wins.

export type LinuxMode = "mmu" | "nommu";

const MODE_KEY = "yore.linux.mode";

interface ModeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): ModeStorage | undefined {
  return (globalThis as { localStorage?: ModeStorage }).localStorage;
}

export function normalizeLinuxMode(value: unknown): LinuxMode {
  return value === "mmu" ? "mmu" : "nommu";
}

export function loadLinuxMode(storage: ModeStorage | undefined = browserStorage()): LinuxMode {
  try {
    return normalizeLinuxMode(storage?.getItem(MODE_KEY));
  } catch {
    return "nommu";
  }
}

export function saveLinuxMode(
  mode: LinuxMode,
  storage: ModeStorage | undefined = browserStorage(),
): void {
  try {
    storage?.setItem(MODE_KEY, mode);
  } catch {
    // Private mode/quota failures leave the in-memory selection usable for the
    // current app instance; it simply falls back to NOMMU after reload.
  }
}

export function linuxModeLabel(mode: LinuxMode): string {
  return mode === "mmu" ? "MMU" : "NOMMU";
}
