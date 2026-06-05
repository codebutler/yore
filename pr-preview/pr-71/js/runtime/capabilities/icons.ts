// pc-os/icons — the vendored icon-set manifest + per-set attribution / emoji map,
// read host-side and returned as inert data. The icon-browser app (Glyphs) runs
// in a NO-DOM compartment that cannot fetch; this curated facade reads the three
// build-time JSONs (scripts/build-icon-manifest.py output + the dotto emoji map +
// the noun-project credits) once, caches them, and hands back plain parsed data.
//
// INERT: only structured JSON (objects / arrays / strings) crosses the membrane
// — no host object, the same contract pc-os/vfs.list + pc-os/storage.getJson use.
// Paths are fetched RELATIVE so they resolve against the document base (works at
// the Pages "/pc/" subpath + PR previews, like the Icon recipe's mask URLs).
// HOST realm (fetch allowed).

/** dir (e.g. "pixelarticons") → its svg filenames. */
export type IconManifest = Record<string, string[]>;
/** noun-project filename → its required CC-BY credit. */
export type Attribution = Record<string, { name: string; creator: string; url: string }>;
/** dotto svg filename → the emoji character it depicts. */
export type EmojiMap = Record<string, string>;

async function fetchJson<T>(rel: string): Promise<T> {
  const res = await fetch(rel, { cache: "force-cache" });
  if (!res.ok) throw new Error(`[pc-os/icons] fetch ${rel} failed (${res.status})`);
  return res.json();
}

let manifestCache: Promise<IconManifest> | null = null;
let attributionCache: Promise<Attribution> | null = null;
let emojiCache: Promise<EmojiMap> | null = null;

/** The full icon manifest (every vendored set's filenames), cached after the
 *  first read. Resolves `{}` if the manifest is unreadable. */
export function manifest(): Promise<IconManifest> {
  if (!manifestCache) manifestCache = fetchJson<IconManifest>("img/icons/manifest.json").catch(() => ({}));
  return manifestCache;
}

/** Per-icon CC-BY credit for the noun-project set ({} if unreadable). */
export function attribution(): Promise<Attribution> {
  if (!attributionCache) attributionCache = fetchJson<Attribution>("img/icons/noun-project/attribution.json").catch(() => ({}));
  return attributionCache;
}

/** dotto filename → emoji character ({} if unreadable). */
export function emojiMap(): Promise<EmojiMap> {
  if (!emojiCache) emojiCache = fetchJson<EmojiMap>("img/icons/dotto/emoji-map.json").catch(() => ({}));
  return emojiCache;
}
