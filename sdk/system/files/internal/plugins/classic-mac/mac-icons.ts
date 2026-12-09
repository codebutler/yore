import { propertyAt } from "../../../../../std/record.ts";
// Classic Mac icon-family decoding: ICN# (32×32 1-bit + mask), icl4 /
// icl8 (4/8-bit indexed color, sharing ICN#'s mask), and the 16×16
// small family ics#/ics4/ics8. Resolves an application's own icon via
// BNDL/FREF and a file's custom icon (family id −16455). Pure leaf —
// outputs raw RGBA; PNG/data-URL encoding is the caller's concern so
// this stays bun-testable with no canvas.
//
// Palettes are the documented QuickDraw system CLUTs:
// - 4-bit: the classic 16-color palette (white…black).
// - 8-bit: 215 color-cube entries (channel values FF,CC,99,66,33,00,
//   white first, minus the black corner) + 10-step ramps of red, green,
//   blue, and gray + black at 255.

import { getResource, listResources } from "./resource-fork.ts";

export const CUSTOM_ICON_ID = -16455;
const CDEV_ICON_ID = -4064;

// Classic Mac file types that carry their own icon (BNDL/FREF or standard
// family id) inside their resource fork even when kHasBundle isn't set.
const SELF_ICON_TYPES = new Set([
  "APPL",
  "APPC",
  "APPE",
  "appe",
  "cdev",
  "INIT",
  "RDEV",
  "PRER",
  "dfil",
  "FNDR",
  "zsys",
  "adrp",
  "scri",
  "fdrv",
]);

/** Whether this classic Mac OSType typically carries its own icon family in
 *  its resource fork (applications, control panels, extensions, drivers…). */
export function hasSelfIconType(macType: string): boolean {
  return SELF_ICON_TYPES.has(macType);
}

const CLUT4 = [
  0xffffff, 0xfbf305, 0xff6403, 0xdd0907, 0xf20884, 0x4700a5, 0x0000d3, 0x02abea, 0x1fb714,
  0x006412, 0x562c05, 0x90713a, 0xc0c0c0, 0x808080, 0x404040, 0x000000,
];

function buildClut8(): number[] {
  const v = [0xff, 0xcc, 0x99, 0x66, 0x33, 0x00];
  const out: number[] = [];
  for (const r of v) {
    for (const g of v) {
      for (const b of v) {
        if (r === 0 && g === 0 && b === 0) continue; // black moves to 255
        out.push((r << 16) | (g << 8) | b);
      }
    }
  }
  const ramp = [0xee, 0xdd, 0xbb, 0xaa, 0x88, 0x77, 0x55, 0x44, 0x22, 0x11];
  for (const r of ramp) out.push(r << 16);
  for (const g of ramp) out.push(g << 8);
  for (const b of ramp) out.push(b);
  for (const w of ramp) out.push((w << 16) | (w << 8) | w);
  out.push(0x000000);
  return out;
}
const CLUT8 = buildClut8();

function byteAt(bytes: Uint8Array, offset: number): number {
  const byte = bytes[offset];
  if (byte === undefined)
    throw new RangeError(`Classic Mac icon byte ${String(offset)} is missing`);
  return byte;
}

function paletteColor(palette: readonly number[], index: number): number {
  const color = palette[index];
  if (color === undefined)
    throw new RangeError(`Classic Mac palette entry ${String(index)} is missing`);
  return color;
}

export interface DecodedIcon {
  size: number; // 16 or 32
  rgba: Uint8ClampedArray<ArrayBuffer>; // size*size*4
}

function bit(bytes: Uint8Array, i: number): number {
  return (byteAt(bytes, i >> 3) >> (7 - (i & 7))) & 1;
}

// Compose indexed/1-bit pixels + a 1-bit mask into RGBA.
function compose(
  size: number,
  colorAt: (i: number) => number, // 0xRRGGBB
  mask: Uint8Array | null,
): DecodedIcon {
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const c = colorAt(i);
    rgba[i * 4] = (c >> 16) & 0xff;
    rgba[i * 4 + 1] = (c >> 8) & 0xff;
    rgba[i * 4 + 2] = c & 0xff;
    rgba[i * 4 + 3] = mask ? (bit(mask, i) ? 255 : 0) : 255;
  }
  return { size, rgba };
}

/**
 * Decode one icon family (by resource id) from a fork: best color depth
 * first (icl8 > icl4 > ICN#, then the ics small family), always masked
 * by the family's 1-bit mask when present.
 */
export function decodeIconFamily(fork: Uint8Array, id: number): DecodedIcon | null {
  const icnMask = splitMask(getResource(fork, "ICN#", id), 32);
  const large =
    decodeIndexed(getResource(fork, "icl8", id), 32, 8, icnMask) ||
    decodeIndexed(getResource(fork, "icl4", id), 32, 4, icnMask) ||
    decodeMono(icnMask, 32);
  if (large) return large;
  const icsMask = splitMask(getResource(fork, "ics#", id), 16);
  return (
    decodeIndexed(getResource(fork, "ics8", id), 16, 8, icsMask) ||
    decodeIndexed(getResource(fork, "ics4", id), 16, 4, icsMask) ||
    decodeMono(icsMask, 16)
  );
}

interface MonoPair {
  image: Uint8Array;
  mask: Uint8Array;
}

// 'ICN#'/'ics#' resources are image bitmap then mask bitmap, each
// size*size/8 bytes.
function splitMask(res: Uint8Array | null, size: number): MonoPair | null {
  const n = (size * size) / 8;
  if (!res || res.length < n * 2) return null;
  return { image: res.subarray(0, n), mask: res.subarray(n, n * 2) };
}

function decodeMono(pair: MonoPair | null, size: number): DecodedIcon | null {
  if (!pair) return null;
  return compose(size, (i) => (bit(pair.image, i) ? 0x000000 : 0xffffff), pair.mask);
}

function decodeIndexed(
  res: Uint8Array | null,
  size: number,
  depth: 4 | 8,
  mask: MonoPair | null,
): DecodedIcon | null {
  const expect = (size * size * depth) / 8;
  if (!res || res.length < expect) return null;
  const colorAt =
    depth === 8
      ? (i: number) => paletteColor(CLUT8, byteAt(res, i))
      : (i: number) => paletteColor(CLUT4, (byteAt(res, i >> 1) >> (i & 1 ? 0 : 4)) & 0xf);
  return compose(size, colorAt, mask ? mask.mask : null);
}

// An application's or bundled item's own icon: BNDL maps local icon ids to
// resource ids, FREF maps file types to local icon ids; the FREF matching
// `fileType` (or APPL) picks the family. Falls back to -4064 for classic
// Control Panels (cdev), then family 128, then the lowest-id icon family in
// the fork — real forks are messy and a plausible icon beats a missing one.
export function appIconFamilyId(fork: Uint8Array, fileType = "APPL"): number | null {
  const bndl = getResource(fork, "BNDL", 128) || firstOfType(fork, "BNDL");
  if (bndl && bndl.length >= 8) {
    const u16 = (o: number) => (byteAt(bndl, o) << 8) | byteAt(bndl, o + 1);
    try {
      const typeCount = u16(6) + 1;
      let o = 8;
      const tables: Record<string, [number, number][]> = {};
      for (let t = 0; t < typeCount && o + 6 <= bndl.length; t++) {
        const type = String.fromCharCode(
          byteAt(bndl, o),
          byteAt(bndl, o + 1),
          byteAt(bndl, o + 2),
          byteAt(bndl, o + 3),
        );
        const count = u16(o + 4) + 1;
        o += 6;
        const pairs: [number, number][] = [];
        for (let i = 0; i < count && o + 4 <= bndl.length; i++, o += 4) {
          pairs.push([u16(o), u16(o + 2)]);
        }
        tables[type] = pairs;
      }
      const frefs = propertyAt(tables, "FREF") || [];
      const icons = propertyAt(tables, "ICN#") || [];
      let applFallback: number | null = null;
      for (const [, frefResId] of frefs) {
        const fref = getResource(fork, "FREF", asI16(frefResId));
        if (!fref || fref.length < 6) continue;
        const frefType = String.fromCharCode(
          byteAt(fref, 0),
          byteAt(fref, 1),
          byteAt(fref, 2),
          byteAt(fref, 3),
        );
        const localIcon = (byteAt(fref, 4) << 8) | byteAt(fref, 5);
        const hit = icons.find(([local]) => local === localIcon);
        if (!hit) continue;
        const famId = asI16(hit[1]);
        if (frefType === fileType) return famId;
        if (frefType === "APPL" && applFallback === null) applFallback = famId;
      }
      if (applFallback !== null) return applFallback;
    } catch {
      /* fall through to heuristics */
    }
  }
  if (fileType === "cdev" && hasFamily(fork, CDEV_ICON_ID)) return CDEV_ICON_ID;
  if (hasFamily(fork, 128)) return 128;
  return lowestFamilyId(fork);
}

function asI16(v: number): number {
  return v & 0x8000 ? v - 0x10000 : v;
}

function firstOfType(fork: Uint8Array, type: string): Uint8Array | null {
  const refs = listResources(fork);
  const ref = refs?.find((r) => r.type === type);
  return ref ? fork.subarray(ref.offset + 4, ref.offset + 4 + ref.length) : null;
}

const FAMILY_TYPES = ["ICN#", "icl8", "icl4", "ics#", "ics8", "ics4"];

function hasFamily(fork: Uint8Array, id: number): boolean {
  const refs = listResources(fork);
  return !!refs?.some((r) => FAMILY_TYPES.includes(r.type) && r.id === id);
}

function lowestFamilyId(fork: Uint8Array): number | null {
  const refs = listResources(fork);
  if (!refs) return null;
  let best: number | null = null;
  for (const r of refs) {
    if (!FAMILY_TYPES.includes(r.type)) continue;
    if (r.id === CUSTOM_ICON_ID) continue;
    if (best == null || r.id < best) best = r.id;
  }
  return best;
}

/**
 * The one entry point inspect() uses: pick the right family for the
 * file (custom icon wins; applications, control panels, extensions,
 * and other bundled files use their BNDL icon) and decode it. Returns
 * null when the fork carries no usable icon.
 */
export function resolveMacIcon(
  fork: Uint8Array,
  opts: { hasCustomIcon?: boolean; isApp?: boolean; hasBundle?: boolean; macType?: string },
): DecodedIcon | null {
  if (opts.hasCustomIcon) {
    const custom = decodeIconFamily(fork, CUSTOM_ICON_ID);
    if (custom) return custom;
  }
  if (opts.isApp || opts.hasBundle || (opts.macType ? hasSelfIconType(opts.macType) : false)) {
    const famId = appIconFamilyId(fork, opts.macType || "APPL");
    if (famId != null) {
      const icon = decodeIconFamily(fork, famId);
      if (icon) return icon;
    }
  }
  return null;
}
