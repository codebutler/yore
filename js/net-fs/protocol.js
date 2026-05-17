// Wire protocol for the net-fs subsystem. Three Trystero actions on
// the `cb-netfs` room:
//
//   hello   — broadcast, peers announce { hostname, pubkey } on join +
//             heartbeat. Receivers update the host roster.
//   nfsReq  — targeted, file-system request (list / stat / read / write).
//   nfsResp — targeted, response correlated by reqId.
//
// Action names have to fit Trystero's 12-byte limit.

export const ROOM = 'cb-netfs';
export const APP_ID = 'cb-netfs';

export const ACT_HELLO = 'hello';
export const ACT_REQ = 'nfsReq';
export const ACT_RESP = 'nfsResp';

export const PROTOCOL_VERSION = 1;

// Request kinds. Host rejects anything else.
export const KIND_LIST  = 'list';
export const KIND_STAT  = 'stat';
export const KIND_READ  = 'read';
export const KIND_WRITE = 'write';

// Host-enforced limits.
export const MAX_BYTES = 1024 * 1024;       // 1 MB per file (read or write)
export const REQ_TIMEOUT_MS = 8000;

// Heartbeat / staleness.
export const HEARTBEAT_MS = 60 * 1000;
export const STALE_MS = 5 * 60 * 1000;      // drop a roster entry after no hello

// The single network-exposed folder, relative to a host's /Home. Writes
// from other peers may only land under this prefix; reads of this prefix
// return empty (write-only, like Mac OS Classic's Drop Box).
export const DROP_BOX = '/Drop Box';

// Short correlation ids. 8 hex chars = 4 bytes — plenty for request
// in-flight uniqueness given our pending map is at most a few entries.
export function newReqId() {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}
