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
  parseNostrUri,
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

export { localOriginUpload, type LocalUploadResult } from "./local-upload.ts";

export { mediaProxyUrl, resolveMediaDisplayUrl, MAX_PROXY_BYTES } from "./media-url.ts";

export { DEFAULT_RELAYS, DEFAULT_BLOSSOM_SERVERS, userRelays, setUserRelays } from "./relays.ts";

export { verifyNip05, parseNip05, clearNip05Cache, type Nip05Status } from "./nip05.ts";

export { isMockNostrEnabled, mockReset, mockInject, mockAll, type MockNostrEvent } from "./mock.ts";
