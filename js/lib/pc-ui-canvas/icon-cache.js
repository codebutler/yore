// SVG-URL → Skia Paths cache. Wasm-dependent (needs CanvasKit's
// `Path.MakeFromSVGString`), so unit-tested via the pure svg-icon.js
// helper rather than this module.
//
// Lifecycle:
//   * Synchronous `getIcon(url)` returns the cached entry (or null).
//   * Async `loadIcon(url)` fetches the SVG, extracts paths, builds
//     a Skia Path per d-string, and stores them. Idempotent + race-safe
//     for concurrent first-loads (returns the in-flight promise).
//
// Cached entry shape:
//   { viewBox: {x,y,w,h}, paths: ck.Path[] }
//
// Paths are SVG-coord-space Skia Paths — the paint pass applies
// `fitContain` to scale + translate them into the destination box.

import { initSkia } from "./skia.js";
import { extractIcon } from "./svg-icon.js";

/** @type {Map<string, { viewBox: any, paths: any[] }>} */
const cache = new Map();
/** @type {Map<string, Promise<any>>} */
const inflight = new Map();

export function getIcon(url) {
  return cache.get(url) || null;
}

export async function loadIcon(url) {
  const hit = cache.get(url);
  if (hit) return hit;
  const pending = inflight.get(url);
  if (pending) return pending;

  const promise = (async () => {
    const ck = await initSkia();
    const text = await fetch(url).then((r) => {
      if (!r.ok) throw new Error(`icon fetch failed: ${url} ${r.status}`);
      return r.text();
    });
    const parsed = extractIcon(text);
    if (!parsed) throw new Error(`icon empty/unparseable: ${url}`);
    const paths = [];
    for (const d of parsed.paths) {
      const p = ck.Path.MakeFromSVGString(d);
      if (p) paths.push(p);
    }
    const entry = { viewBox: parsed.viewBox, paths };
    cache.set(url, entry);
    inflight.delete(url);
    return entry;
  })();
  inflight.set(url, promise);
  return promise;
}
