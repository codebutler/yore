import { isUnknownArray } from "../../sdk/std/array.ts";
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
    id: "yoremoji",
    label: "Yoremoji",
    dir: "yore/yoremoji",
    mono: false,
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
      { id: "yoremoji", label: "Yoremoji" },
    ],
  },
];

export interface NounAttribution {
  name: string;
  creator: string;
  url?: string;
}
export interface GlyphData {
  manifest: Partial<Record<string, string[]>>;
  yoremojiFileToEmoji: Record<string, string>;
  // The checked source also retains its human-readable _comment metadata.
  nounAttribution: Record<string, NounAttribution | string>;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function manifestRecord(value: unknown): value is Record<string, string[]> {
  return (
    record(value) &&
    Object.values(value).every(
      (files) => isUnknownArray(files) && files.every((file) => typeof file === "string"),
    )
  );
}
function emojiRecord(value: unknown): value is Record<string, string> {
  return record(value) && Object.values(value).every((file) => typeof file === "string");
}
function attribution(value: unknown): value is NounAttribution {
  return (
    record(value) &&
    typeof value.name === "string" &&
    typeof value.creator === "string" &&
    (value.url === undefined || typeof value.url === "string")
  );
}
function attributionRecord(value: unknown): value is Record<string, NounAttribution | string> {
  return (
    record(value) &&
    Object.entries(value).every(([key, entry]) =>
      key === "_comment" ? typeof entry === "string" : attribution(entry),
    )
  );
}

/** Admit generated sidecar data before the view indexes file/credit fields.
 * Valid source records are retained, including Noun Project's comment. */
export function admitGlyphData(
  manifest: unknown,
  yoremojiMap: unknown,
  nounAttribution: unknown,
): GlyphData {
  if (!manifestRecord(manifest)) throw new TypeError("Invalid icon manifest");
  if (!emojiRecord(yoremojiMap)) throw new TypeError("Invalid Yoremoji map");
  if (!attributionRecord(nounAttribution)) throw new TypeError("Invalid Noun Project attribution");
  const yoremojiFileToEmoji: Record<string, string> = {};
  for (const [emoji, file] of Object.entries(yoremojiMap)) yoremojiFileToEmoji[file] = emoji;
  return { manifest, yoremojiFileToEmoji, nounAttribution };
}

export interface Pair {
  set: IconSet;
  file: string;
}

// Load manifest + Yoremoji map + noun-project attribution in parallel and
// invert the yoremoji map (emoji → file becomes file → emoji, what the tiles and
// statusbar look up by). Each fetch degrades to {} so a missing sidecar file
// never blanks the whole browser.
export async function loadGlyphData(
  read: (path: string) => Promise<Uint8Array>,
): Promise<GlyphData> {
  const json = (path: string, validate: (value: unknown) => unknown): Promise<unknown> =>
    read(path)
      .then((bytes) => validate(JSON.parse(new TextDecoder().decode(bytes))))
      .catch((error: unknown) => {
        console.warn(`[glyphs] could not load ${path}:`, error);
        return {};
      });
  const [manifest, yoremojiMap, nounAttribution] = await Promise.all([
    json(ICONS_ROOT + "manifest.json", (value) => {
      if (!manifestRecord(value)) throw new TypeError("Invalid icon manifest");
      return value;
    }),
    json(ICONS_ROOT + "yore/yoremoji/emoji-map.json", (value) => {
      if (!emojiRecord(value)) throw new TypeError("Invalid emoji map");
      return value;
    }),
    json(ICONS_ROOT + "noun-project/attribution.json", (value) => {
      if (!attributionRecord(value)) throw new TypeError("Invalid icon attribution");
      return value;
    }),
  ]);
  return admitGlyphData(manifest, yoremojiMap, nounAttribution);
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
    for (const file of data.manifest[id] || []) out.push({ set, file });
  }
  return out;
}

// The query filter — `query` is already trimmed + lowercased by the view's
// debounce; an empty query passes the join through untouched.
export function filterPairs(
  pairs: Pair[],
  query: string,
  yoremojiFileToEmoji?: Record<string, string>,
): Pair[] {
  if (!query) return pairs;
  return pairs.filter(
    (p) =>
      p.file.toLowerCase().includes(query) ||
      (p.set.id === "yoremoji" && !!yoremojiFileToEmoji?.[p.file]?.includes(query)),
  );
}
