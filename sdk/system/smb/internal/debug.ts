// The SMB pipeline's trace, off unless asked for:
//
//   localStorage["yore.smb.debug"] = "1"
//
// Keeps a bounded ring of recent lines (never logging passwords, NTLM hashes,
// or session keys) and exposes `yoreSmb.dump()` when enabled.

import { readLocalStorage } from "../../../platform/storage.ts";

const KEY = "yore.smb.debug";
const RING = 400;
const ring: string[] = [];
let stateReader: () => unknown = () => null;

/** Whether the SMB debug trace is enabled. */
export function debugOn(): boolean {
  try {
    return readLocalStorage(KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Testing only: list this desktop's own SMB server in Neighbors
 * (`localStorage["yore.smb.listSelf"] = "1"`), so the client path can be
 * exercised in a browser without a guest VM.
 */
export function listSelf(): boolean {
  try {
    return readLocalStorage("yore.smb.listSelf") === "1";
  } catch {
    return false;
  }
}

/** Record one trace line when debug logging is enabled. */
export function dbg(...parts: unknown[]): void {
  if (!debugOn()) return;
  const line = parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ");
  ring.push(`${new Date().toISOString().slice(11, 23)} ${line}`);
  if (ring.length > RING) ring.splice(0, ring.length - RING);
  console.debug("[smb]", line);
}

/** Install `yoreSmb.dump()` when debug logging is enabled. */
export function installDump(read: () => unknown): void {
  stateReader = read;
  if (!debugOn()) return;
  Object.assign(globalThis, {
    yoreSmb: {
      dump: () => ({ state: stateReader(), log: [...ring] }),
    },
  });
}
