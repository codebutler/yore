// Wire protocol for the net-fs subsystem. Four Trystero actions share the
// `yore-netfs` room: presence, request/response file sharing, and raw IPv6.

import { MAX_FAR_BYTES } from "../../files/internal/piece-writer.ts";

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
/** A file whole: its record with a `body`. `text: true` says the body is the
 *  file's words; a body without it may be a data URL of its bytes. */
export const KIND_READ = "read";
/** Part of a file's bytes: `payload` is `{ at, count }` (at most
 *  MAX_PART_BYTES), the answer `{ bytes: <base64>, size: <the whole file's>,
 *  modifiedAt }`. A file longer than one KIND_READ answer is read so.
 *  Added within protocol version 2: a host that predates it answers EINVAL,
 *  and the client reads the file whole with KIND_READ instead. */
export const KIND_BYTES = "bytes";
/** A new file whole, in one request: `{ type, body, creator? }`, `body` its
 *  words or a picture's data URL, at most MAX_BYTES long. The answer is `{ path,
 *  size }`, the size what the host reads there (an older one does not say).
 *  Errors: ETOOBIG, EEXIST, ENAMETOOLONG, ENOSPC. */
export const KIND_WRITE = "write";
/** A new file in pieces, for one that KIND_WRITE cannot carry. Every request
 *  has `{ id, at, bytes }`: an id of the sender's making (hex), how many bytes
 *  went before, and the next as base64 (at most MAX_PART_BYTES). The first has
 *  no bytes and says what is coming: `{ type, size, mime?, creator?, text? }`
 *  (`text: true`: the bytes are the words of a file of this type, in UTF-8), or
 *  `grows: true` instead of the size, when the sender does not know it yet.
 *  Each answer is `{ at: <bytes kept so far> }`. The last has `end: true` and
 *  `size`, the total; its answer, `{ size }`, comes when the file is in its
 *  place, and is what the host reads there. `drop: true` gives it up. The host
 *  makes the file empty at the start (or takes the empty one that the same
 *  neighbor made with KIND_WRITE just before), exchanges it for the whole one
 *  at the end, and removes it when no piece comes for a minute, the sender
 *  leaves, or an error is answered: ESTALE (no such file is on its way, or the
 *  piece is not the next), EBUSY (too many are), EEXIST, EFBIG (over
 *  MAX_FILE_BYTES, over the size it said, or over MAX_BYTES from somebody the
 *  host does not know), EACCES (it does not know them any more), ENAMETOOLONG,
 *  EIO (not all of it came), ENOSPC (also: what all who are not known may store
 *  there together is used up).
 *  Added within protocol version 2: a host that predates it answers EINVAL. */
export const KIND_PUT = "put";
/** Stop pushing change events for a folder and everything below it ("/":
 *  every folder), sent when a share is unmounted or a host disconnected.
 *  Added within protocol version 2 so mixed versions keep working: a host
 *  that predates it answers EINVAL (an unknown kind) and keeps pushing until
 *  the peer leaves, and the client drops events for what it has not mounted;
 *  a client that predates it never sends it, and the host keeps a list's
 *  watch until the peer leaves, as before. */
export const KIND_UNWATCH = "unwatch";
/** A small picture of a file, made by the host: `payload` is `{ px }`, one of
 *  THUMBNAIL_SIZES. The answer is `{ type: THUMBNAIL_TYPE, bytes: <base64>,
 *  modifiedAt, size? }`, a picture that fits a `px` square and is at most
 *  MAX_THUMBNAIL_BYTES long, with the time and length of the file it shows;
 *  or null, when this file has none. A host gives one only of a file the peer
 *  may read. Errors of its own: ENOTSUP, this host draws none at all; EBUSY,
 *  too many are waiting or it has only just started, so ask again another
 *  time; ERANGE, a size that is not offered.
 *  Added within protocol version 2: a host that predates it answers EINVAL,
 *  as for any unknown kind. After EINVAL or ENOTSUP the client does not ask
 *  that host again until it leaves and comes back. */
export const KIND_THUMBNAIL = "thumbnail";
export const THUMBNAIL_SIZES: readonly number[] = [32, 64, 128, 256];
/** The one lossy format that every host encodes (native ones write no WebP). */
export const THUMBNAIL_TYPE = "image/jpeg";
export const MAX_THUMBNAIL_BYTES = 64 * 1024;
/** How long an answer is waited for; a host drops what has waited as long. */
export const THUMBNAIL_TIMEOUT_MS = 20_000;

// Bus topic for roster changes. Subscribers re-query getRoster().
export const TOPIC_ROSTER_CHANGED = "yore.netfs.roster-changed";

export const MAX_BYTES = 1024 * 1024;
export const MAX_PART_BYTES = 256 * 1024;
/** The longest name, type or creator of a file that a peer may give. */
export const MAX_LABEL = 255;
/** The longest file sent or read in pieces. */
export const MAX_FILE_BYTES = MAX_FAR_BYTES;
export const REQ_TIMEOUT_MS = 8000;
/** The host may have to store what came, or a whole file, before it answers. */
export const PUT_TIMEOUT_MS = 60_000;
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
