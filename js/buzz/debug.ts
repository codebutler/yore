// Diagnostic logging for the Buzz app. Routes through console.debug so
// you can filter the dev-tools console to just our chatter
// ("[Buzz]" in the filter box). Important state-transition events go
// through console.log so they show without filtering.

import { setDevHook } from "../../sdk/platform/dev-hooks.ts";

const PREFIX = "[Buzz]";

export function log(...args: unknown[]): void {
  console.log(PREFIX, ...args);
}
export function dbg(...args: unknown[]): void {
  console.debug(PREFIX, ...args);
}
export function warn(...args: unknown[]): void {
  console.warn(PREFIX, ...args);
}
export function err(...args: unknown[]): void {
  console.error(PREFIX, ...args);
}

// Short hex preview used when dumping pubkeys. 12 chars is enough to
// uniquely identify a peer in a small chat without flooding the log.
export function shortPub(hex: string): string {
  if (!hex || typeof hex !== "string") return "?";
  return hex.length > 16 ? hex.slice(0, 8) + "…" + hex.slice(-4) : hex;
}

// Crude size estimate for action payloads — useful to spot fat messages.
// Payloads are arbitrary wire data, so this genuinely takes anything.
export function payloadSize(p: unknown): number {
  try {
    return JSON.stringify(p).length;
  } catch {
    return -1;
  }
}

// State dumper. Installed onto window when the chat boots so users (or
// support) can call `__buzzDiag()` from the console and paste the result.
export function installDumper(getState: () => unknown): void {
  if (typeof window === "undefined") return;
  setDevHook("__buzzDiag", () => {
    const s = getState();
    console.log(PREFIX, "diag dump:", s);
    return s;
  });
}
