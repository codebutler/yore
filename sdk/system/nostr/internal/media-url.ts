// sdk/system/nostr/internal/media-url.ts — COEP-safe display URLs for remote media/avatars.
// Primary: same-origin SW `/media-proxy?url=…`. Secondary: blob: when a
// CORS fetch already succeeds.

import { createReadUrl } from "../../../platform/read-url.ts";

const MAX_PROXY_BYTES = 12 * 1024 * 1024; // keep in sync with sw.js

/** Build the SW media-proxy URL for an https remote. Relative to page base. */
export function mediaProxyUrl(remoteUrl: string): string {
  const u = new URL(remoteUrl);
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("mediaProxyUrl: only http(s) allowed");
  }
  // Resolve against document base so PR previews under /yore/pr-preview/… work.
  const base = typeof location !== "undefined" ? location.href : "http://localhost/";
  // Prefer root-absolute under the SW scope: path ends with /media-proxy
  const pathBase =
    typeof location !== "undefined" ? location.pathname.replace(/\/[^/]*$/, "/") : "/";
  const abs = pathBase.endsWith("/") ? pathBase + "media-proxy" : pathBase + "/media-proxy";
  const out = new URL(abs, base);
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
    const res = await fetch(remoteUrl, { mode: "cors", credentials: "omit" });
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
