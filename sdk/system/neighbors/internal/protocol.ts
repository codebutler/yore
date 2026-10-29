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
export const KIND_WRITE = "write";

export const MAX_BYTES = 1024 * 1024;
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
