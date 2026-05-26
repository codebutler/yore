// Wire protocol constants for the Wire app. Single Trystero room (`cb-wire`)
// with the actions enumerated below. Names must fit Trystero's 12-byte
// limit. Payload shapes are documented in
// /root/.claude/plans/let-s-create-a-napster-like-modular-origami.md.

export const ROOM   = 'cb-wire';
export const APP_ID = 'cb-wire';

export const PROTOCOL_VERSION = 1;

export const ACT_HELLO   = 'hello';
export const ACT_SEARCH  = 'srch';
export const ACT_HIT     = 'hit';
export const ACT_XF_REQ  = 'xfReq';
export const ACT_XF_CHK  = 'xfChunk';
export const ACT_XF_ERR  = 'xfErr';
export const ACT_XF_Q    = 'xfQueued';
export const ACT_LS_REQ  = 'lsReq';
export const ACT_LS_RESP = 'lsResp';
export const ACT_CHAT    = 'chat';
export const ACT_PING    = 'ping';
export const ACT_PONG    = 'pong';

// Chunking + limits.
export const CHUNK_SIZE          = 64 * 1024;
export const MAX_FILE_BYTES      = 16 * 1024 * 1024;
export const REQ_TIMEOUT_MS      = 8_000;
export const XF_CHUNK_TIMEOUT_MS = 15_000;
export const HEARTBEAT_MS        = 30_000;
export const SEARCH_DEBOUNCE_MS  = 250;
export const UPLOAD_SLOTS        = 2;
export const WISHLIST_RESCAN_MS  = 5 * 60 * 1000;

// 4-byte hex correlation ids — enough for in-flight uniqueness across
// the handful of pending requests a single peer ever has open.
export function newReqId() {
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}
