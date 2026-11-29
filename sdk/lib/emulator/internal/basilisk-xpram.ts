// basilisk-xpram.ts — the guest's parameter RAM, as Basilisk II keeps it.
//
// The engine loads XPRAM at start from `$HOME/.basilisk_ii_xpram` (the
// non-Linux branch of xpram_unix.cpp; HOME is Emscripten's /home/web_user)
// and writes it back from its one-second timer about once a minute when it
// changed (xpram_watchdog), and a last time from XPRAMExit when the guest
// shuts down. A host Power Off ends the worker without XPRAMExit, so the
// worker also follows the engine's once-a-second change report
// (applyPramReport). So persisting PRAM is: seed that file before main(),
// watch it and the report, keep the last copy. A file without the "NuMc" signature at 0x0c makes the engine
// load its defaults instead (main.cpp), so only signed images are kept. A
// machine with no saved PRAM starts from factoryXpram().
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

/**
 * The parameter RAM a new machine boots with: the engine's own defaults
 * (main.cpp InitAll, mihaip/macemu @ b8f4eb88, applied when no signed file
 * exists) plus AppleTalk on, as a Mac with an Ethernet card came configured.
 *
 * AppleTalk is not Basilisk's `appletalk` pref on purpose. That pref
 * (ether_helpers.h enable_apple_talk_in_pram) writes SPConfig 0x20, port B
 * "unused", and does it on every boot after the file loads, so it would
 * override the user's own Chooser setting each time. Measured on System 7.5:
 * with 0x20 the guest probed over EtherTalk at boot, then marked the port
 * asynchronous (0x22) and the Chooser showed Inactive; clicking Active writes
 * 0x21, port B "AppleTalk", which is what this image carries.
 *
 * `nodeHint` is the AppleTalk node the guest tries first (XPRAM 0x12). With
 * port B set to AppleTalk and EtherTalk selected, System 7.5 starts its AARP
 * probes from this byte and writes the node it ends up with back there:
 * measured with the frame trace, a fresh machine with 0x2a here probed
 * 65280.42 first, one with 0x01 probed 65280.1, and a saved image held the
 * node it had used. The network hint (0xde) is left alone. Machines that are
 * clones all start at node 1 otherwise, while a real Mac's saved hint drifts
 * apart with use. Anything outside the user node range 1–253 (0 is "unknown",
 * 254 reserved, 255 broadcast) falls back to 1.
 */
export function factoryXpram(opts: { nodeHint?: number } = {}): Uint8Array {
  const x = new Uint8Array(XPRAM_BYTES);
  const set = (at: number, ...bytes: number[]) => {
    x.set(bytes, at);
  };
  set(0x01, 0x80); // InternalWaitFlags = DynWait (don't wait for SCSI at boot)
  set(0x08, 0x13, 0x88, 0x00, 0xcc);
  set(0x0c, 0x4e, 0x75, 0x4d, 0x63); // "NuMc" signature
  set(0x10, 0xa8, 0x00); // standard PRAM values
  const hint = opts.nodeHint;
  const node =
    typeof hint === "number" && Number.isInteger(hint) && hint >= 1 && hint <= 253 ? hint : 1;
  set(0x12, node); // AppleTalk node ID hint (port B: EtherTalk here)
  set(0x13, 0x21); // SPConfig: port A async, port B AppleTalk
  set(0x14, 0xcc, 0x0a, 0xcc, 0x0a);
  set(0x1c, 0x00, 0x02, 0x63, 0x00);
  set(0x76, 0x00, 0x01); // OSDefault = MacOS
  set(0xbd, 0x01, 0x2a); // AppleTalk zone name "*"
  set(0xde, 0xff); // AppleTalk network number hint
  return x;
}

/** Byte-for-byte equality, for "did the engine write something new". */
export function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const PRAM_CHANGE = /^PRAM\[([0-9a-f]{1,2})\] changed from ([0-9a-f]{2}) to ([0-9a-f]{2})$/i;

/**
 * Apply one line of the engine's own PRAM report to `image` in place, and say
 * whether it was one. Once a second the engine compares XPRAM with its last
 * copy and prints every byte that moved (pram_helpers.h CheckPRAM:
 * `PRAM[13] changed from 21 to 22`), but it writes the file only from its
 * one-minute watchdog. Following the report keeps a hard stop from losing a
 * setting made in the last minute. The file, when it is written, wins.
 */
export function applyPramReport(image: Uint8Array, line: string): boolean {
  const m = PRAM_CHANGE.exec(line.trim());
  if (!m) return false;
  const offset = m[1],
    value = m[3];
  if (offset === undefined || value === undefined) throw new Error("Missing PRAM report capture");
  const at = parseInt(offset, 16);
  if (at >= image.length) return false;
  image[at] = parseInt(value, 16);
  return true;
}
