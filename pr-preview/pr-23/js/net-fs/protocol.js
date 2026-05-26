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

// Default shared folder for new identities, relative to a host's /Home.
// The actual shared-folder set is stored per-identity (see identity.js)
// and may include more than just this one; this constant only seeds the
// default for a fresh install.
export const DEFAULT_SHARED = '/Shared';

// Short correlation ids. 8 hex chars = 4 bytes — plenty for request
// in-flight uniqueness given our pending map is at most a few entries.
export function newReqId() {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}
