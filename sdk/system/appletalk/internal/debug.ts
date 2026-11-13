// The AppleTalk pipeline's trace, off unless asked for:
//
//   localStorage["yore.appletalk.debug"] = "1"   (then reload)
//
// Every stage logs through `dbg()` with the `[appletalk]` prefix — service
// state changes, worker lifecycle, request ids, each volume call (op, path,
// status, bytes, ms), the engine's own log, and per-turn poll timing — and
// keeps the last lines in a ring that `yoreAppleTalk.dump()` returns (with the
// service's state) for pasting into a bug report.

import { readLocalStorage } from "../../../platform/storage.ts";

const KEY = "yore.appletalk.debug";
const RING = 400;
const ring: string[] = [];
let state: () => unknown = () => null;

/** Whether the trace is on (read once per call: cheap, and follows a flip). */
export function debugOn(): boolean {
  try {
    return readLocalStorage(KEY) === "1";
  } catch {
    return false;
  }
}

/** The engine's log level for a station opened now: trace (0) with
 *  localStorage["yore.appletalk.engineTrace"]="1" (every ATP header, very
 *  loud), debug (1) with the debug flag, else warnings (3). */
export function engineLogLevel(): number {
  try {
    if (readLocalStorage("yore.appletalk.engineTrace") === "1") return 0;
  } catch {
    /* no storage */
  }
  return debugOn() ? 1 : 3;
}

/** Testing only: list this desktop's own AppleShare server in Neighbors
 *  (localStorage["yore.appletalk.listSelf"]="1"), so the client path can be
 *  driven in a browser with no Mac. A loopback, not a Mac. */
export function listSelf(): boolean {
  try {
    return readLocalStorage("yore.appletalk.listSelf") === "1";
  } catch {
    return false;
  }
}

/** One trace line, when the trace is on. */
export function dbg(...parts: unknown[]): void {
  if (!debugOn()) return;
  const line = parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ");
  ring.push(`${new Date().toISOString().slice(11, 23)} ${line}`);
  if (ring.length > RING) ring.splice(0, ring.length - RING);
  console.debug("[appletalk]", line);
}

/** Installs `yoreAppleTalk.dump()` while the trace is on. */
export function installDump(
  read: () => unknown,
  request?: (op: number, payload: Uint8Array) => Promise<{ status: number; payload: Uint8Array }>,
): void {
  state = read;
  if (!debugOn()) return;
  Object.assign(globalThis, {
    yoreAppleTalk: {
      dump: () => ({ state: state(), log: [...ring] }),
      ...(request ? { request } : {}),
    },
  });
}
