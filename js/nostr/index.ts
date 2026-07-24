// js/nostr/index.ts — system Nostr service entry (NDK + Blossom + media + audit).

export {
  recordUpload,
  listUploads,
  getUpload,
  markUploadDeleted,
  removeUploadRow,
  type UploadAuditRow,
} from "./audit.ts";

export {
  ensureNostr,
  _resetNostrForTests,
  encodeNpub,
  decodeNpubOrHex,
  type NostrHandle,
  type NostrNote,
  type NostrFilter,
} from "./ensure.ts";

export {
  blossomUpload,
  blossomDelete,
  blossomServers,
  setBlossomServers,
  blossomAuthHeader,
  type BlossomUploadResult,
} from "./blossom.ts";

export { mediaProxyUrl, resolveMediaDisplayUrl, MAX_PROXY_BYTES } from "./media-url.ts";

export { DEFAULT_RELAYS, DEFAULT_BLOSSOM_SERVERS } from "./relays.ts";

export { isMockNostrEnabled, mockReset, mockInject, mockAll, type MockNostrEvent } from "./mock.ts";
