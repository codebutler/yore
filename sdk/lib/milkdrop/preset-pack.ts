import { itemAt, requiredItem } from "../../std/array.ts";
// The MilkDrop preset pack: thousands of `.milk` files (and, optionally, the
// textures they sample) in ONE buffer, so a visualizer fetches a single file
// instead of ten thousand. Pure and headless: it imports nothing, so a worker
// and `bun test` load it alike. `vendor/projectm/build-presets.mjs` writes the
// pack; the file on disk is this buffer gzip-compressed, and the reader
// decompresses it (`DecompressionStream("gzip")`) before `decodePresetPack`.
//
// Layout: ASCII `YMDP`, u32le version, u32le index byte length, the UTF-8 JSON
// index `[{ path, kind, offset, length }]`, then the payload. `offset` counts
// from the start of the payload.

/** One file going into a pack: its pack-relative path, what it is, and its bytes. */
export interface PackEntry {
  readonly path: string;
  readonly kind: "preset" | "texture";
  readonly bytes: Uint8Array;
}

/** A preset's display name (file name without `.milk`) and its directory in the pack. */
export interface PresetInfo {
  readonly name: string;
  readonly folder: string;
}

/** A decoded pack: the presets in path order, their text on request, and the textures. */
export interface PresetPack {
  readonly presets: readonly PresetInfo[];
  /** The `.milk` text of the preset at `index` in `presets`. */
  presetText(index: number): string;
  readonly textures: readonly { readonly path: string; readonly bytes: Uint8Array }[];
}

const MAGIC = [0x59, 0x4d, 0x44, 0x50]; // "YMDP"
const VERSION = 1;
const HEADER = 12;

/** Where a file is in the payload, and what it is. */
export interface IndexRow {
  readonly path: string;
  readonly kind: "preset" | "texture";
  readonly offset: number;
  readonly length: number;
}

function isIndexRow(value: unknown): value is IndexRow {
  return (
    typeof value === "object" &&
    value !== null &&
    "path" in value &&
    typeof value.path === "string" &&
    "kind" in value &&
    (value.kind === "preset" || value.kind === "texture") &&
    "offset" in value &&
    typeof value.offset === "number" &&
    Number.isSafeInteger(value.offset) &&
    value.offset >= 0 &&
    "length" in value &&
    typeof value.length === "number" &&
    Number.isSafeInteger(value.length) &&
    value.length >= 0
  );
}

/** Code-point order, so a pack is byte-identical on every machine and locale. */
function byPath(a: PackEntry, b: PackEntry): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** Packs `entries` into one uncompressed buffer; presets sort by path, then textures. */
export function encodePresetPack(entries: readonly PackEntry[]): Uint8Array {
  const ordered = [
    ...entries.filter((e) => e.kind === "preset").sort(byPath),
    ...entries.filter((e) => e.kind === "texture").sort(byPath),
  ];
  const rows: IndexRow[] = [];
  let offset = 0;
  for (const e of ordered) {
    rows.push({ path: e.path, kind: e.kind, offset, length: e.bytes.length });
    offset += e.bytes.length;
  }
  const index = new TextEncoder().encode(JSON.stringify(rows));
  const out = new Uint8Array(HEADER + index.length + offset);
  out.set(MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, VERSION, true);
  view.setUint32(8, index.length, true);
  out.set(index, HEADER);
  const base = HEADER + index.length;
  ordered.forEach((e, i) => {
    out.set(e.bytes, base + requiredItem(rows, i).offset);
  });
  return out;
}

/** A pack's index by itself: what is where in its payload. */
export function decodePackIndex(json: Uint8Array): readonly IndexRow[] {
  const rows: unknown = JSON.parse(new TextDecoder().decode(json));
  if (!Array.isArray(rows) || !rows.every(isIndexRow)) throw new Error("invalid preset pack index");
  return rows;
}

export function presetInfo({ path }: IndexRow): PresetInfo {
  const slash = path.lastIndexOf("/");
  const file = path.slice(slash + 1);
  return {
    name: file.endsWith(".milk") ? file.slice(0, -5) : file,
    folder: slash < 0 ? "" : path.slice(0, slash),
  };
}

/** Reads a buffer made by `encodePresetPack`; throws on a wrong magic, version or a truncated pack. */
export function decodePresetPack(bytes: Uint8Array): PresetPack {
  if (bytes.length < HEADER || MAGIC.some((m, i) => bytes[i] !== m)) {
    throw new Error("not a preset pack");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== VERSION) throw new Error(`unsupported preset pack version ${String(version)}`);
  const indexLength = view.getUint32(8, true);
  const base = HEADER + indexLength;
  if (base > bytes.length) throw new Error("preset pack index runs past the end");
  const rows = decodePackIndex(bytes.subarray(HEADER, base));
  const slice = (row: IndexRow): Uint8Array => {
    const start = base + row.offset;
    if (start + row.length > bytes.length) {
      throw new Error(`preset pack entry ${row.path} runs past the end`);
    }
    return bytes.subarray(start, start + row.length);
  };
  for (const row of rows) slice(row);

  const presetRows = rows.filter((r) => r.kind === "preset");
  const decoder = new TextDecoder();
  return {
    presets: presetRows.map(presetInfo),
    presetText(index) {
      const row = itemAt(presetRows, index);
      if (!row) throw new Error(`no preset at index ${String(index)}`);
      return decoder.decode(slice(row));
    },
    textures: rows
      .filter((r) => r.kind === "texture")
      .map((r) => ({ path: r.path, bytes: slice(r) })),
  };
}
