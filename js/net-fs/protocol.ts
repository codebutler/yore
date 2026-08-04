// Wire protocol for the net-fs subsystem. Three Trystero actions on
// the `yore-netfs` room:
//
//   hello   — broadcast, peers announce { hostname, pubkey } on join +
//             heartbeat. Receivers update the host roster.
//   nfsReq  — targeted, file-system request (list / stat / read / write).
//   nfsResp — targeted, response correlated by reqId.
//
// Action names have to fit Trystero's 12-byte limit.

export const ROOM = "yore-netfs";
export const APP_ID = "yore-netfs";

export const ACT_HELLO = "hello";
export const ACT_REQ = "nfsReq";
export const ACT_RESP = "nfsResp";

export const PROTOCOL_VERSION = 1;

// Request kinds. Host rejects anything else.
export const KIND_LIST = "list";
export const KIND_STAT = "stat";
export const KIND_READ = "read";
export const KIND_WRITE = "write";

// Host-enforced limits.
export const MAX_BYTES = 1024 * 1024; // 1 MB per file (read or write)
export const REQ_TIMEOUT_MS = 8000;

// Heartbeat / staleness.
export const HEARTBEAT_MS = 60 * 1000;
export const STALE_MS = 5 * 60 * 1000; // drop a roster entry after no hello

// Default shared folder for new identities, relative to a host's /Home.
// The actual shared-folder set is stored per-identity (see identity.js)
// and may include more than just this one; this constant only seeds the
// default for a fresh install.
export const DEFAULT_SHARED = "/Shared";

// ── guest-connect sub-protocol (plan L7/L8) ─────────────────────────────
// One extra targeted action, `nfsGc`, multiplexes cross-pc guest TCP streams
// and remote VM-name resolution over the same Trystero room. Every message
// is JSON: { v, t, id, ... } where `t` is one of the GC_* kinds and `id` is
// the opener-chosen stream/request correlation id (newReqId()). Stream bytes
// ride as base64 (`b64`) in GC_DATA messages, chunked at GC_CHUNK.
//
//   open        { id, destAddr, destPort, srcAddr?, srcPort? } → openResp
//   openResp    { id, ok, error? }
//   data        { id, b64 }
//   close       { id, error? }              (either side, either direction)
//   resolve     { id, vmLabel }             → resolveResp
//   resolveResp { id, addr: string|null }   (30s-TTL semantics client-side)
//   ping        { id }                      → pingResp (app-level echo; the
//   pingResp    { id }                        shell's `ping` measures RTT over
//                                             the P2P bridge — ICMP can't
//                                             cross it, streams are TCP-only)
export const ACT_GC = "nfsGc";

export const GC_OPEN = "open";
export const GC_OPEN_RESP = "openResp";
export const GC_DATA = "data";
export const GC_CLOSE = "close";
export const GC_RESOLVE = "resolve";
export const GC_RESOLVE_RESP = "resolveResp";
export const GC_PING = "ping";
export const GC_PING_RESP = "pingResp";

/** Max stream payload bytes per GC_DATA message (pre-base64). */
export const GC_CHUNK = 16 * 1024;
/** Client-side TTL for a remote VM-name answer (plan L6/L7: 30 s). */
export const GC_RESOLVE_TTL_MS = 30 * 1000;

// Short correlation ids. 8 hex chars = 4 bytes — plenty for request
// in-flight uniqueness given our pending map is at most a few entries.
export function newReqId() {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}
