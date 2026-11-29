// sdk/system/nostr/internal/local-upload.ts — Escape hatch B: same-origin SW upload when
// public Blossom CORS/auth fails. Stores bytes in the SW Cache API and
// serves them at /media/<sha256> with CORP. Weaker interop (other clients
// won't resolve the URL) — prefer Blossom when it works.

import { recordUpload, type UploadAuditRow } from "./audit.ts";
import { isMockNostrEnabled } from "./mock.ts";
import { bytesToHex } from "../../../std/hex.ts";

export interface LocalUploadResult {
  sha256: string;
  url: string;
  server: string;
  mime: string;
  size: number;
  audit: UploadAuditRow;
  local: true;
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return bytesToHex(new Uint8Array(digest));
}

function mediaUploadHref(): string {
  // Same directory as the page (works under /pc/ and pr-preview/pr-N/).
  return new URL("media-upload", location.href.replace(/\/[^/]*$/, "/")).href;
}

/** PUT bytes to same-origin `/media-upload` (handled by sw.js). */
export async function localOriginUpload(
  blob: Blob,
  opts: { sourceApp: string; mime?: string } = { sourceApp: "chirp" },
): Promise<LocalUploadResult> {
  const mime = opts.mime || blob.type || "application/octet-stream";
  const buf = await blob.arrayBuffer();
  const sha256 = await sha256Hex(buf);
  const base = location.href.replace(/\/[^/]*$/, "/");

  if (isMockNostrEnabled()) {
    const url = new URL("media/" + sha256, base).href;
    const server = new URL(base).origin + " (local)";
    const audit = await recordUpload({
      sha256,
      url,
      server,
      mime,
      size: blob.size,
      uploadedAt: Date.now(),
      sourceApp: opts.sourceApp,
    });
    return { sha256, url, server, mime, size: blob.size, audit, local: true };
  }

  const finalRes = await fetch(mediaUploadHref(), {
    method: "PUT",
    headers: { "Content-Type": mime },
    body: blob,
  });
  if (!finalRes.ok) {
    throw new Error(`local media-upload failed: ${String(finalRes.status)}`);
  }
  const j = (await finalRes.json()) as { sha256?: string; url?: string };
  const outSha = j.sha256 || sha256;
  const url = j.url || new URL("media/" + outSha, base).href;
  const server = new URL(base).origin + " (local)";
  const audit = await recordUpload({
    sha256: outSha,
    url,
    server,
    mime,
    size: blob.size,
    uploadedAt: Date.now(),
    sourceApp: opts.sourceApp,
  });
  return { sha256: outSha, url, server, mime, size: blob.size, audit, local: true };
}
