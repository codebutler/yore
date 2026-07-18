// debug.ts — opt-in tracing for the wan0 uplink. Turn it on with
//   localStorage["cb.vnet.wanDebug"] = "1"   (then reload + reproduce)
// and every step of the DNS-forward / Wisp path logs with a [vnet-wan] prefix,
// so a stuck `nslookup` / `curl` in a guest can be traced end to end.
//
// Headless-safe: localStorage is read lazily inside dbg (guarded), so the pure
// wan modules that import this stay importable under `bun test` without a DOM.

export function wanDebugEnabled(): boolean {
  try {
    return localStorage.getItem("cb.vnet.wanDebug") === "1";
  } catch {
    return false;
  }
}

/** Log with the [vnet-wan] prefix when the debug flag is set; otherwise a no-op. */
export function dbg(...args: unknown[]): void {
  if (wanDebugEnabled()) console.log("[vnet-wan]", ...args);
}
