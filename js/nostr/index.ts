// js/nostr/index.ts — system Nostr service entry.
// NDK / Blossom / media-proxy land in later Phase 1 commits; audit log is
// available immediately for settings-nostr and future upload callers.

export {
  recordUpload,
  listUploads,
  getUpload,
  markUploadDeleted,
  removeUploadRow,
  type UploadAuditRow,
} from "./audit.ts";

/** Placeholder until NDK is vendored — callers should await this before
 *  relay work. Today it only ensures identity can be loaded later. */
export async function ensureNostr(): Promise<void> {
  // Phase 1: construct NDK + signer from js/identity.
}
