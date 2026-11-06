// Glyphs store — the icon-set corpus (per-set metadata + sidebar grouping),
// the manifest/emoji-map/attribution loader, and the pure set×manifest join +
// query filter the view's computeds call. No DOM, no signals — headless-clean
// at module load (the fetches live inside loadGlyphData()).

export const ICONS_ROOT = "img/icons/";
export const ALL_SET_ID = "all";

export interface IconSet {
  id: string;
  label: string;
  dir: string;
  root?: string;
  mono: boolean;
  source?: string;
}

// Per-set metadata — label, directory, render mode, upstream source (linked
// from the statusbar). `root` overrides ICONS_ROOT for sets vendored elsewhere
// (the cursor pack). `mono: false` keeps multi-color art (cursors carry black
// fill + white outline, which a mask would collapse).
export const SETS: IconSet[] = [
  {
    id: "pixelarticons",
    label: "Pixelarticons v2",
    dir: "pixelarticons",
    mono: true,
    source: "https://pixelarticons.com/",
  },
  {
    id: "pixelarticons-v1",
    label: "Pixelarticons v1",
    dir: "pixelarticons/v1",
    mono: true,
    source: "https://github.com/halfmage/pixelarticons/tree/v1.8.2",
  },
  {
    id: "pixelarticons-cursors",
    label: "Pixelarticons Cursors",
    dir: "pixelarticons/svg",
    root: "img/cursors/",
    mono: false,
    source: "https://pixelarticons.com/free/svg-cursors/",
  },
  {
    id: "hackernoon-regular",
    label: "HackerNoon Reg.",
    dir: "hackernoon/regular",
    mono: true,
    source: "https://github.com/hackernoon/pixel-icon-library",
  },
  {
    id: "hackernoon-solid",
    label: "HackerNoon Solid",
    dir: "hackernoon/solid",
    mono: true,
    source: "https://github.com/hackernoon/pixel-icon-library",
  },
  {
    id: "hackernoon-brands",
    label: "HackerNoon Brands",
    dir: "hackernoon/brands",
    mono: true,
    source: "https://github.com/hackernoon/pixel-icon-library",
  },
  {
    id: "hackernoon-purcats",
    label: "HackerNoon Purcats",
    dir: "hackernoon/purcats",
    mono: true,
    source: "https://github.com/hackernoon/pixel-icon-library",
  },
  {
    id: "noun-project",
    label: "Noun Project",
    dir: "noun-project",
    mono: true,
    source: "https://thenounproject.com/",
  },
  { id: "yore", label: "Custom", dir: "yore", mono: true },
  {
    id: "dotto",
    label: "Dotto Emoji",
    dir: "dotto",
    mono: false,
    source: "https://github.com/meritite-union/dotto-emoji",
  },
];
export const SET_BY_ID: Record<string, IconSet> = Object.fromEntries(SETS.map((s) => [s.id, s]));

// Sidebar groupings — header → set ids with short variant labels. Zero-count
// sets are skipped at render.
export const SIDEBAR_GROUPS: Array<{
  header: string | undefined;
  items: Array<{ id: string; label: string }>;
}> = [
  { header: undefined, items: [{ id: ALL_SET_ID, label: "All" }] },
  {
    header: "Pixelarticons",
    items: [
      { id: "pixelarticons-v1", label: "Icons v1" },
      { id: "pixelarticons", label: "Icons v2" },
      { id: "pixelarticons-cursors", label: "Cursors" },
    ],
  },
  {
    header: "HackerNoon",
    items: [
      { id: "hackernoon-regular", label: "Regular" },
      { id: "hackernoon-solid", label: "Solid" },
      { id: "hackernoon-brands", label: "Brands" },
      { id: "hackernoon-purcats", label: "Purcats" },
    ],
  },
  {
    header: "Other",
    items: [
      { id: "noun-project", label: "Noun Project" },
      { id: "yore", label: "Custom" },
      { id: "dotto", label: "Dotto Emoji" },
    ],
  },
];

export interface GlyphData {
  manifest: Record<string, string[]>;
  dottoFileToEmoji: Record<string, string>;
  nounAttribution: Record<string, { name: string; creator: string; url?: string }>;
}

export interface Pair {
  set: IconSet;
  file: string;
}

// Load manifest + dotto emoji map + noun-project attribution in parallel and
// invert the dotto map (emoji → file becomes file → emoji, what the tiles and
// statusbar look up by). Each fetch degrades to {} so a missing sidecar file
// never blanks the whole browser.
export async function loadGlyphData(
  read: (path: string) => Promise<Uint8Array>,
): Promise<GlyphData> {
  const json = <T>(path: string, decode: (value: unknown) => T, fallback: T): Promise<T> =>
    read(path)
      .then((bytes) => decode(JSON.parse(new TextDecoder().decode(bytes))))
      .catch((error: unknown) => {
        console.warn(`[glyphs] could not load ${path}:`, error);
        return fallback;
      });
  const [manifest, dottoMap, nounAttribution] = await Promise.all([
    json(ICONS_ROOT + "manifest.json", decodeManifest, {}),
    json(ICONS_ROOT + "dotto/emoji-map.json", decodeEmojiMap, {}),
    json(ICONS_ROOT + "noun-project/attribution.json", decodeAttribution, {}),
  ]);
  const dottoFileToEmoji: Record<string, string> = {};
  for (const [emoji, file] of Object.entries(dottoMap)) {
    dottoFileToEmoji[file] = emoji;
  }
  return { manifest, dottoFileToEmoji, nounAttribution };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeManifest(value: unknown): GlyphData["manifest"] {
  if (!record(value)) throw new TypeError("Invalid icon manifest");
  const result: GlyphData["manifest"] = {};
  for (const [set, files] of Object.entries(value)) {
    if (!Array.isArray(files) || !files.every((file: unknown) => typeof file === "string"))
      throw new TypeError(`Invalid icon files: ${set}`);
    result[set] = files;
  }
  return result;
}

function decodeEmojiMap(value: unknown): Record<string, string> {
  if (!record(value)) throw new TypeError("Invalid emoji map");
  const result: Record<string, string> = {};
  for (const [emoji, file] of Object.entries(value)) {
    if (typeof file !== "string") throw new TypeError(`Invalid emoji file: ${emoji}`);
    result[emoji] = file;
  }
  return result;
}

function decodeAttribution(value: unknown): GlyphData["nounAttribution"] {
  if (!record(value)) throw new TypeError("Invalid icon attribution");
  const result: GlyphData["nounAttribution"] = {};
  for (const [file, item] of Object.entries(value)) {
    if (file === "_comment" && typeof item === "string") continue;
    if (
      !record(item) ||
      typeof item.name !== "string" ||
      typeof item.creator !== "string" ||
      (item.url !== undefined && typeof item.url !== "string")
    )
      throw new TypeError(`Invalid icon attribution: ${file}`);
    result[file] = {
      name: item.name,
      creator: item.creator,
      ...(item.url === undefined ? {} : { url: item.url }),
    };
  }
  return result;
}

// The set×manifest join: every (set, file) pair for the active set — or for
// every set when `activeId` is ALL_SET_ID. Empty until the manifest loads.
export function joinPairs(data: GlyphData | null, activeId: string): Pair[] {
  if (!data) return [];
  const ids = activeId === ALL_SET_ID ? SETS.map((s) => s.id) : [activeId];
  const out: Pair[] = [];
  for (const id of ids) {
    const set = SET_BY_ID[id];
    if (!set) continue;
    if (!set) continue;
    for (const file of data.manifest[id] || []) out.push({ set, file });
  }
  return out;
}

// The query filter — `query` is already trimmed + lowercased by the view's
// debounce; an empty query passes the join through untouched.
export function filterPairs(pairs: Pair[], query: string): Pair[] {
  return query ? pairs.filter((p) => p.file.toLowerCase().includes(query)) : pairs;
}
