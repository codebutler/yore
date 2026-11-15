// debug.ts — opt-in tracing for the wan0 uplink. Turn it on with
//   localStorage["yore.vnet.wanDebug"] = "1"   (then reload + reproduce)
// and every step of the DNS-forward / Wisp path logs with a [vnet-wan] prefix,
// so a stuck `nslookup` / `curl` in a guest can be traced end to end.
//
// Headless-safe: localStorage is read lazily inside dbg (guarded), so the pure
// wan modules that import this stay importable under `bun test` without a DOM.

export function wanDebugEnabled(): boolean {
  try {
    return readLocalStorage("yore.vnet.wanDebug") === "1";
  } catch {
    return false;
  }
}

/** Log with the [vnet-wan] prefix when the debug flag is set; otherwise a no-op. */
export function dbg(...args: unknown[]): void {
  if (wanDebugEnabled()) console.log("[vnet-wan]", ...args);
}

function byteAt(bytes: Uint8Array, offset: number): number {
  const byte = bytes[offset];
  if (byte === undefined) throw new RangeError(`IPv4 packet byte ${String(offset)} is missing`);
  return byte;
}

/**
 * For a raw IPv4 packet carrying a TCP segment with the SYN flag set (a SYN or
 * SYN/ACK — the return-path frames a guest connect hinges on), return a decoded
 * one-line detail + a hex dump of the IP+TCP header; otherwise null. Used to
 * verify the return SYN/ACK is well-formed (checksums, seq/ack, TTL) at both the
 * slirp-emit (`wan tun tx`) and bridge-deliver (`pool→guest`) chokepoints, so a
 * guest that rejects the frame can be diagnosed OFFLINE from one capture.
 */
export function tcpSynDetail(ip: Uint8Array): string | null {
  if (ip.length < 40 || byteAt(ip, 0) >> 4 !== 4 || byteAt(ip, 9) !== 6) return null; // not IPv4/TCP
  const ihl = (byteAt(ip, 0) & 0x0f) * 4;
  const t = ihl; // TCP header offset within the IP packet
  if (ip.length < t + 20) return null;
  const flags = byteAt(ip, t + 13);
  if (!(flags & 0x02)) return null; // SYN only
  const u16 = (o: number) => (byteAt(ip, o) << 8) | byteAt(ip, o + 1);
  const u32 = (o: number) =>
    (byteAt(ip, o) * 0x1000000 +
      (byteAt(ip, o + 1) << 16) +
      (byteAt(ip, o + 2) << 8) +
      byteAt(ip, o + 3)) >>>
    0;
  const hex = Array.from(ip.subarray(0, t + 20), (b) => b.toString(16).padStart(2, "0")).join("");
  return (
    `SYN${flags & 0x10 ? "/ACK" : ""} seq=${String(u32(t + 4))} ack=${String(u32(t + 8))} ` +
    `ttl=${String(byteAt(ip, 8))} win=${String(u16(t + 14))} ipck=0x${u16(10).toString(16)} tcpck=0x${u16(t + 16).toString(16)} ` +
    `doff=${String((byteAt(ip, t + 12) >> 4) * 4)} | ${hex}`
  );
}
import { readLocalStorage } from "../../../../platform/storage.ts";
