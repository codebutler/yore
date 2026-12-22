// Wire protocol for the net-fs subsystem. Four Trystero actions share the
// `yore-netfs` room: presence, request/response file sharing, and raw IPv6.

export const ROOM = "yore-netfs";
export const APP_ID = "yore-netfs";

export const ACT_HELLO = "hello";
export const ACT_REQ = "nfsReq";
export const ACT_RESP = "nfsResp";
export const ACT_EVT = "nfsEvt";
/** Raw IPv6 packet overlay. Binary ArrayBuffer payloads only; never JSON/base64. */
export const ACT_IP6 = "nfs6";

export const PROTOCOL_VERSION = 2;
export const HELLO_TAG = "yore-netfs-hello-v2";
export const HELLO_MAX_AGE_MS = 3 * 60_000;

export const KIND_LIST = "list";
export const KIND_STAT = "stat";
export const KIND_READ = "read";
/** Part of a file's bytes: `payload` is `{ at, count }` (at most
 *  MAX_PART_BYTES), the answer `{ bytes: <base64>, size: <the whole file's> }`.
 *  Added within protocol version 2: a host that predates it answers EINVAL,
 *  and the client reads the file whole with KIND_READ instead. */
export const KIND_BYTES = "bytes";
export const KIND_WRITE = "write";
/** Stop pushing change events for a folder and everything below it ("/":
 *  every folder), sent when a share is unmounted or a host disconnected.
 *  Added within protocol version 2 so mixed versions keep working: a host
 *  that predates it answers EINVAL (an unknown kind) and keeps pushing until
 *  the peer leaves, and the client drops events for what it has not mounted;
 *  a client that predates it never sends it, and the host keeps a list's
 *  watch until the peer leaves, as before. */
export const KIND_UNWATCH = "unwatch";

// Bus topic for roster changes. Subscribers re-query getRoster().
export const TOPIC_ROSTER_CHANGED = "yore.netfs.roster-changed";

export const MAX_BYTES = 1024 * 1024;
export const MAX_PART_BYTES = 256 * 1024;
export const REQ_TIMEOUT_MS = 8000;
export const EVT_DEBOUNCE_MS = 250;

export const HEARTBEAT_MS = 60 * 1000;
export const STALE_MS = 5 * 60 * 1000;

/** Default shared folder for new identities, relative to a host's /Home. */
export const DEFAULT_SHARED = "/Shared";

export function newReqId() {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}
