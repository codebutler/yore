// companions.ts — catalog/exe files that must sit next to a PE at launch.
// DOM-free leaf (bun-tested).
//
// Write is a ShellExecute stub that needs wordpad.exe beside it. WordPad
// LoadLibrary's RICHED20.DLL at runtime (not in its PE import table), so the
// guest VFS needs that file beside it.

/** Catalog demo id → remote paths under the wine-assembly demo root. */
export const DEMO_COMPANION_REMOTES: Partial<Record<string, string[]>> = {
  write: ["binaries/win98-apps/wordpad.exe"],
};

/** Guest exe basename (lowercase) → same remotes, for Open… / older installs. */
export const EXE_COMPANION_REMOTES: Partial<Record<string, string[]>> = {
  "write.exe": ["binaries/win98-apps/wordpad.exe"],
};
