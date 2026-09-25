// sdk/system/nostr.ts — system Nostr service entry (NDK + Blossom + media + audit).

export {
  recordUpload,
  listUploads,
  getUpload,
  markUploadDeleted,
  removeUploadRow,
  type UploadAuditRow,
} from "./nostr/internal/audit.ts";

export {
  ensureNostr,
  _resetNostrForTests,
  encodeNpub,
  decodeNpubOrHex,
  parseNostrUri,
  type NostrHandle,
  type NostrNote,
  type NostrFilter,
} from "./nostr/internal/ensure.ts";

export {
  blossomUpload,
  blossomDelete,
  blossomServers,
  setBlossomServers,
  blossomAuthHeader,
  type BlossomUploadResult,
} from "./nostr/internal/blossom.ts";

export { localOriginUpload, type LocalUploadResult } from "./nostr/internal/local-upload.ts";

export {
  mediaProxyUrl,
  resolveMediaDisplayUrl,
  MAX_PROXY_BYTES,
} from "./nostr/internal/media-url.ts";

export {
  DEFAULT_RELAYS,
  DEFAULT_BLOSSOM_SERVERS,
  userRelays,
  setUserRelays,
} from "./nostr/internal/relays.ts";

export {
  verifyNip05,
  parseNip05,
  clearNip05Cache,
  type Nip05Status,
} from "./nostr/internal/nip05.ts";

export {
  isMockNostrEnabled,
  mockReset,
  mockInject,
  mockAll,
  type MockNostrEvent,
} from "./nostr/internal/mock.ts";
