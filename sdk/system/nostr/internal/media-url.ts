// sdk/system/nostr/internal/media-url.ts — COEP-safe display URLs for remote media/avatars.
// Primary: same-origin SW `/media-proxy?url=…`. Secondary: blob: when a
// CORS fetch already succeeds.

import { createReadUrl } from "../../../platform/read-url.ts";
import { webFetch } from "../../../platform/web-fetch.ts";

const MAX_PROXY_BYTES = 12 * 1024 * 1024; // keep in sync with sw.js

/** Build the SW media-proxy URL for an https remote: the one path beside sw.js. */
export function mediaProxyUrl(remoteUrl: string): string {
  const u = new URL(remoteUrl);
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("mediaProxyUrl: only http(s) allowed");
  }
  // From this file's place, so previews under a folder and app workers have it.
  // Not named as a file here: it is none, and a packaged app's build looks for those.
  const out = new URL("media-proxy", new URL("../../../../", import.meta.url));
  out.searchParams.set("url", remoteUrl);
  return out.pathname + out.search;
}

/**
 * Resolve a displayable same-origin URL for remote media.
 * Tries CORS fetch → blob:; falls back to SW proxy URL (no fetch yet —
 * the <img>/<video> src hits the SW).
 */
export async function resolveMediaDisplayUrl(remoteUrl: string): Promise<string> {
  if (!remoteUrl || typeof remoteUrl !== "string") throw new Error("resolveMediaDisplayUrl: empty");
  if (remoteUrl.startsWith("blob:") || remoteUrl.startsWith("data:")) return remoteUrl;
  try {
    const res = await webFetch(remoteUrl, { mode: "cors", credentials: "omit" });
    if (res.ok) {
      const len = Number(res.headers.get("content-length") || 0);
      if (len && len > MAX_PROXY_BYTES) throw new Error("too large");
      const blob = await res.blob();
      if (blob.size > MAX_PROXY_BYTES) throw new Error("too large");
      return (await createReadUrl(blob)).url;
    }
  } catch {
    /* fall through to proxy */
  }
  return mediaProxyUrl(remoteUrl);
}

export { MAX_PROXY_BYTES };
