// companions.ts — catalog/exe files that must sit next to a PE at launch.
// DOM-free leaf (bun-tested). Write is a ShellExecute stub that needs
// wordpad.exe in the same guest directory.

/** Catalog demo id → remote paths under the wine-assembly demo root. */
export const DEMO_COMPANION_REMOTES: Record<string, string[]> = {
  write: ["binaries/win98-apps/wordpad.exe"],
};

/** Guest exe basename (lowercase) → same remotes, for Open… / older installs. */
export const EXE_COMPANION_REMOTES: Record<string, string[]> = {
  "write.exe": ["binaries/win98-apps/wordpad.exe"],
};
