// frame-debug.ts — opt-in tracing of the frames that enter the vnet bridge
// from its ports (guest ports and the host station port). Turn it on with
//   localStorage["yore.vnet.frameDebug"] = "1"   (then reload + reproduce)
// and every frame a port hands the bridge logs one `[vnet-frame]` line: the
// port id, source and destination MAC, the ethertype (or, for an 802.3 frame,
// its SNAP or LLC type) and the length. Built to see non-IP traffic (EtherTalk
// DDP/AARP) cross the LAN. It knows one protocol: an AARP frame also says its
// function (request, response, probe) and the AppleTalk addresses in it, the
// one thing a station's hardware address is bound to.
//
// Costs nothing when off: the flag is read once (lazily, guarded, so this leaf
// stays importable under `bun test` without storage), and a caller tests the
// cached boolean before anything is formatted. `refreshFrameDebug()` re-reads
// it; vnet calls that on enable and when a port is added.
import { readLocalStorage } from "../../../platform/storage.ts";

const FLAG = "yore.vnet.frameDebug";
let cached: boolean | null = null;

/** Re-read the flag (vnet calls this on enable and when a port is added). */
export function refreshFrameDebug(): boolean {
  try {
    cached = readLocalStorage(FLAG) === "1";
  } catch {
    cached = false;
  }
  return cached;
}

/** Whether frame tracing is on (cached after the first read). */
export function frameDebugOn(): boolean {
  return cached ?? refreshFrameDebug();
}

function hex(frame: Uint8Array, from: number, count: number, sep: string): string {
  let out = "";
  for (let i = from; i < from + count; i++) {
    if (i > from) out += sep;
    out += (frame[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

const AARP_FUNCTIONS: Record<number, string> = { 1: "request", 2: "response", 3: "probe" };

/** An AppleTalk address `net.node` from AARP's 4-byte form (pad, net, node). */
function atAddress(frame: Uint8Array, at: number): string {
  return `${String(((frame[at + 1] ?? 0) << 8) | (frame[at + 2] ?? 0))}.${String(frame[at + 3] ?? 0)}`;
}

/** AARP (Inside AppleTalk 2nd ed., ch. 2) after the SNAP header at `at`:
 *  ` aarp <function> <src hw> <src at> → <dst hw> <dst at>`. */
function describeAarp(frame: Uint8Array, at: number): string {
  if (frame.length < at + 28) return " aarp (short)";
  const fn = ((frame[at + 6] ?? 0) << 8) | (frame[at + 7] ?? 0);
  const name = AARP_FUNCTIONS[fn] ?? `function ${String(fn)}`;
  return ` aarp ${name} ${hex(frame, at + 8, 6, ":")} ${atAddress(frame, at + 14)} → ${hex(frame, at + 18, 6, ":")} ${atAddress(frame, at + 24)}`;
}

/** One line describing an ethernet frame: `src → dst <type> len N`. */
export function describeFrame(frame: Uint8Array): string {
  if (frame.length < 14) return `runt len ${String(frame.length)}`;
  const src = hex(frame, 6, 6, ":");
  const dst = hex(frame, 0, 6, ":");
  const typeOrLength = ((frame[12] ?? 0) << 8) | (frame[13] ?? 0);
  let type: string;
  if (typeOrLength >= 0x0600) {
    type = `ethertype 0x${typeOrLength.toString(16).padStart(4, "0")}`;
  } else if (frame[14] === 0xaa && frame[15] === 0xaa && frame[16] === 0x03 && frame.length >= 22) {
    type = `802.3 snap ${hex(frame, 17, 3, "")}/0x${hex(frame, 20, 2, "")}`;
    if (hex(frame, 17, 5, "") === "00000080f3") type += describeAarp(frame, 22);
  } else if (frame.length >= 17) {
    type = `802.3 llc ${hex(frame, 14, 1, "")}/${hex(frame, 15, 1, "")}`;
  } else {
    type = "802.3";
  }
  return `${src} → ${dst} ${type} len ${String(frame.length)}`;
}

/** Log a frame entering the bridge from `portId`. Call only when frameDebugOn(). */
export function logFrame(portId: string, frame: Uint8Array): void {
  console.log("[vnet-frame]", portId, describeFrame(frame));
}
