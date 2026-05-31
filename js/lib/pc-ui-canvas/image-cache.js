// Raster background-image cache. Mirror of icon-cache.js but for
// PNG/JPG/WebP-encoded images instead of SVG paths.
//
// API:
//   getImage(url)   sync   — cached SkImage or null.
//   loadImage(url)  async  — fetch + decode + cache.  Idempotent +
//                            race-safe (in-flight promise dedup).
//
// URLs are expected to be absolute. Paint-time callers resolve
// CSS `url(...)` against the document's `baseUrl` (browser:
// location.href; tests: the WPT case's file URL) and hand the
// resolved URL here.
//
// Bun's fetch() handles `file://` URLs natively, so one code path
// works for both runtimes (tests load case-relative images off disk;
// browser hits the network).

import { initSkia } from "./skia.js";

/** @type {Map<string, any>} */
const cache = new Map();
/** @type {Map<string, Promise<any>>} */
const inflight = new Map();

export function getImage(url) {
  return cache.get(url) || null;
}

export async function loadImage(url) {
  const hit = cache.get(url);
  if (hit) return hit;
  const pending = inflight.get(url);
  if (pending) return pending;

  const promise = (async () => {
    const ck = await initSkia();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`image fetch ${url} → ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const img = ck.MakeImageFromEncoded(bytes);
    if (!img) throw new Error(`image decode failed: ${url}`);
    cache.set(url, img);
    inflight.delete(url);
    return img;
  })();
  inflight.set(url, promise);
  return promise;
}

// Extract the bare URL from a CSS `url(...)` token. Handles quoted
// ('foo' / "foo") and bare forms. Strict — input must be ONLY a
// url() token; multi-token values (the `background` shorthand) get
// pre-expanded by the adapter into the `background-image` longhand
// before paint reads them.
const URL_RE = /^\s*url\(\s*(['"]?)([^'")]*)\1\s*\)\s*$/;

export function extractUrl(value) {
  if (typeof value !== "string") return null;
  const m = URL_RE.exec(value);
  return m ? m[2] : null;
}
