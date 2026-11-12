// basilisk-xpram.ts — the guest's parameter RAM, as Basilisk II keeps it.
//
// The engine loads XPRAM at start from `$HOME/.basilisk_ii_xpram` (the
// non-Linux branch of xpram_unix.cpp; HOME is Emscripten's /home/web_user)
// and writes it back from its one-second timer about once a minute when it
// changed (xpram_watchdog). It never runs XPRAMExit: the host ends the worker.
// So persisting PRAM is: seed that file before main(), watch it, keep the
// last copy. A file without the "NuMc" signature at 0x0c makes the engine
// load its defaults instead (main.cpp), so only signed images are kept.
// Pure leaf; bun-tested.

/** MEMFS path the engine reads and writes. */
export const XPRAM_PATH = "/home/web_user/.basilisk_ii_xpram";
/** XPRAM_SIZE for Basilisk II (SheepShaver's is larger). */
export const XPRAM_BYTES = 256;

/** True for a whole Basilisk XPRAM image the engine will accept as-is. */
export function isXpramImage(bytes: Uint8Array | null | undefined): bytes is Uint8Array {
  return (
    !!bytes &&
    bytes.length === XPRAM_BYTES &&
    bytes[0x0c] === 0x4e && // N
    bytes[0x0d] === 0x75 && // u
    bytes[0x0e] === 0x4d && // M
    bytes[0x0f] === 0x63 // c
  );
}

/** Byte-for-byte equality, for "did the engine write something new". */
export function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
