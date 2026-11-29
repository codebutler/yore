// debug.ts — opt-in tracing for the P2P remote-shell lobby. Turn it on with
//   localStorage["yore.shellServer.lobbyDebug"] = "1"   (then reload + reproduce)
// and every hello, roster mutation and remote-connect attempt logs with a
// [shell-lobby] prefix.
//
// Why it exists: a `remote: pubkey must be 64 hex characters` failure on the
// auto-connect path could not be explained after the fact — the lobby sweeps
// stale entries after 45s, so by the time the roster was inspected the peer
// that produced it was gone. The interesting lines are `hello reject` (a peer
// announcing something malformed) and `connect` (the exact string, quoted,
// handed to the validator).
//
// Headless-safe: localStorage is read lazily inside dbg (guarded), so the pure
// modules importing this stay importable under `bun test` without a DOM.

import { readLocalStorage } from "../../../platform/storage.ts";

export function lobbyDebugEnabled(): boolean {
  try {
    return readLocalStorage("yore.shellServer.lobbyDebug") === "1";
  } catch {
    return false;
  }
}

/** Log with the [shell-lobby] prefix when the debug flag is set; otherwise a no-op. */
export function dbg(...args: unknown[]): void {
  if (lobbyDebugEnabled()) console.log("[shell-lobby]", ...args);
}

/**
 * Describe an untrusted pubkey for a log line: quoted, with its length and
 * whether it passes the 64-lowercase-hex shape every consumer requires. A bare
 * value in a console line hides exactly the failures worth seeing (empty
 * string, trailing ellipsis, uppercase, a truncated key).
 */
export function describeKey(value: unknown): string {
  if (typeof value !== "string") return `${JSON.stringify(value)} (not a string)`;
  return `${JSON.stringify(value)} (len=${String(value.length)}, valid=${String(PUBKEY_RE.test(value))})`;
}

/** The one shape a system pubkey may take on the wire: 64 lowercase hex chars. */
export const PUBKEY_RE = /^[0-9a-f]{64}$/;
