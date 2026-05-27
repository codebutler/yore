// Wire protocol for the net-web subsystem — the in-world web. Three
// Trystero actions on the `cb-netweb` room:
//
//   hello   — broadcast presence { hostname, pubkey }.
//             Receivers build the server roster Surf shows in its sidebar;
//             a `serving: false` hello drops the sender from the roster.
//   webReq  — targeted page request (info / get / post).
//   webResp — targeted response correlated by reqId.
//
// Pages are served PHP-style: a page body may embed `<?wren … ?>` blocks
// that the HOST executes (js/net-web/render.js) before sending, so the
// requester only ever receives rendered output, never the script source.
//
// Action names have to fit Trystero's 12-byte limit.

export const ROOM = "cb-netweb";
export const APP_ID = "cb-netweb";

export const ACT_HELLO = "hello";
export const ACT_REQ = "webReq";
export const ACT_RESP = "webResp";

export const PROTOCOL_VERSION = 1;

// Request kinds. Host rejects anything else.
export const KIND_INFO = "info"; // hostname + home path + page list
export const KIND_GET = "get"; // one rendered page by site-relative path
export const KIND_POST = "post"; // submit form fields → render (the page mutates state)

// Host-enforced limits.
export const MAX_BYTES = 1024 * 1024; // 1 MB per page (post-render)
export const REQ_TIMEOUT_MS = 8000;

// Heartbeat / staleness — mirror net-fs.
export const HEARTBEAT_MS = 60 * 1000;
export const STALE_MS = 5 * 60 * 1000; // drop a roster entry after no hello

// Short correlation ids. 8 hex chars = 4 bytes.
export function newReqId() {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}
