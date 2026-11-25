// scripts/atlas/tiger94/ghp.ts
// A reader for Strategic Mapping's GCBUILD 3.0 street files (`<fips>.GHP`),
// the geocoder data on ABI's 1996 STREETS disc, built from TIGER/Line 1994
// (each file's text header says so: "GCBUILD 3.0 … TIGER 94").
//
// Decoded from the engine that reads them, AGISGC.DLL (16-bit Windows NE),
// and checked against it: every item of the District of Columbia's file
// (15,924) decodes to the same vertices, class and name the DLL's own
// GHPGETFIELD returns, run in an emulator (docs/superpowers/specs/
// 2026-11-24-atlas-tiger94.md § "Oracle").
//
// A file is 8 KB blocks. Blocks 0 and up are an enciphered header, spatial
// index nodes and B-tree directory blocks; a data block ("page") holds the
// items of one ZIP code in one stretch of the directory:
//
//   0x00  u32  ZIP code
//   0x04  u16  item count
//   0x06  u16 × 15  section lengths, the sections following one another
//                   from 0x44: 0 item runs, 1 y, 2 x, 3 address-from,
//                   4 address-to, 5-13 unused by street pages, 14 the
//                   page's ZIP codes in item order: (u32 ZIP, u16 items,
//                   u16), the first the header's
//   then the name area, to the end of the page.
//
// Item runs are 6 bytes, covering 1-15 consecutive items that share them
// (u32 d, u8 points, u8 dirs):
//   d bits 0-3 run length · 4-14 name's byte offset in the name area ·
//   15-20 address ranges per item · 21-26 street type (STREET_TYPES[n-1]) ·
//   27-30 class (the engine's drawing layer) · points: vertices per item ·
//   dirs: bit 1 prefix direction DIRECTIONS[dirs >> 5], bit 0 suffix
//   direction DIRECTIONS[(dirs >> 2) & 7].
//
// The y, x and address sections are delta-coded columns (AGISGC seg 2:
// 0x3340), one value per vertex or per range, in item order. Coordinates
// are 1e-4 degree, x positive west, NAD27 (measured: the same chains'
// TIGER/Line 1992 ends match to the unit, raw). An address-from value is
// `from << 1 | left`; the address-to value at the same index is its `to`.
//
// Pure and headless.

import { atIndex } from "../../../apps/atlas/must.ts";
import { NAME_CODEC_B64 } from "./ghp-tables.ts";

export const PAGE_BYTES = 0x2000;
const SECTIONS = 15;
const ITEMS_AT = 0x44;

/** One item: a street chain as one ZIP page files it. */
export interface GhpItem {
  /** The item's ZIP code (the page's ZIP list, section 14). */
  zip: number;
  /** Position in the file: page number and item index (the engine's key). */
  page: number;
  item: number;
  name: string;
  /** Street-type code (STREET_TYPES[type - 1]), 0 for none. */
  type: number;
  /** Direction codes (DIRECTIONS), or -1 for none. */
  dirp: number;
  dirs: number;
  /** The engine's drawing class (0-15). */
  cls: number;
  /** Vertices, 1e-4 degree, [x positive west, y], NAD27. */
  pts: [number, number][];
  /** Address ranges: side L or R, from, to (as filed, from may exceed to). */
  ranges: { side: "L" | "R"; from: number; to: number }[];
}

/** A decoded page, or why the block is not one. */
export type GhpPage = { ok: true; zip: number; items: GhpItem[] } | { ok: false; reason: string };

/**
 * Decodes a delta-coded column (AGISGC seg 2:0x3340): a little-endian int32
 * seed, then per value one of: 00xxxxxx repeat the value x more times;
 * 01xxxxxx add x-32; 10xxxxxx yyyyyyyy add (x<<8|y)-0x2000; 110xxxxx add 1,
 * then x more values each 1 higher; 111xxxxx a b c add (x<<24|a<<16|b<<8|c)
 * -0x10000000. Returns exactly `n` values; throws when the bytes run out.
 */
export function decodeColumn(buf: Uint8Array, n: number): Int32Array {
  const out = new Int32Array(n);
  if (n === 0) return out;
  if (buf.length < 4) throw new Error("ghp: column shorter than its seed");
  let v =
    atIndex(buf, 0) |
    (atIndex(buf, 1) << 8) |
    (atIndex(buf, 2) << 16) |
    (atIndex(buf, 3) << 24) |
    0;
  out[0] = v;
  let p = 4;
  let rep = 0;
  let inc = 0;
  for (let i = 1; i < n; i++) {
    if (rep) rep--;
    else if (inc) {
      inc--;
      v++;
    } else {
      if (p >= buf.length)
        throw new Error(`ghp: column ends at value ${String(i)} of ${String(n)}`);
      const b = atIndex(buf, p++);
      const t = b & 0xc0;
      if (t === 0x00) rep = b & 0x3f;
      else if (t === 0x40) v += (b & 0x3f) - 0x20;
      else if (t === 0x80) v += (((b & 0x3f) << 8) | atIndex(buf, p++)) - 0x2000;
      else if ((b & 0xe0) === 0xc0) {
        inc = b & 0x1f;
        v++;
      } else {
        v +=
          (((b & 0x1f) << 24) |
            (atIndex(buf, p) << 16) |
            (atIndex(buf, p + 1) << 8) |
            atIndex(buf, p + 2)) -
          0x10000000;
        p += 3;
      }
      v |= 0;
    }
    out[i] = v;
  }
  return out;
}

const CODEC = Uint8Array.from(atob(NAME_CODEC_B64), (c) => c.charCodeAt(0));
const int16At = (o: number): number =>
  ((atIndex(CODEC, o) | (atIndex(CODEC, o + 1) << 8)) << 16) >> 16;
const LEFT = Array.from({ length: 15 }, (_, i) => int16At(0x830 + 2 * i));
const RIGHT = Array.from({ length: 15 }, (_, i) => int16At(0x84e + 2 * i));
const ESCAPE = 1;
const END = 2;

/**
 * Decodes one name (AGISGC seg 2:0x6416): the first byte's top seven bits
 * are the first character and its low bit the first code bit; further bits
 * are read most significant first. Each character walks the fixed tree to a
 * leaf k (1-16), the k-th likeliest character after the previous one; 1 is
 * an escape (the next 7 bits are the character), 2 the end. At most 64
 * characters follow the first.
 */
export function decodeName(buf: Uint8Array, at: number): string {
  let p = at;
  if (p >= buf.length) throw new Error("ghp: name outside its page");
  const first = atIndex(buf, p++);
  let prev = first >> 1;
  if (prev === 0) return "";
  const chars = [prev];
  let word = first & 1;
  let left = 1;
  const bit = (): number => {
    if (left === 0) {
      if (p >= buf.length) throw new Error("ghp: name runs past its page");
      word = atIndex(buf, p++);
      left = 8;
    }
    left--;
    return (word >> left) & 1;
  };
  for (let n = 0; n < 0x40; n++) {
    let node = 0;
    do node = bit() ? atIndex(RIGHT, node) : atIndex(LEFT, node);
    while (node > 0);
    let c = atIndex(CODEC, prev * 16 - node - 1);
    if (c === END) break;
    if (c === ESCAPE) {
      c = 0;
      for (let k = 0; k < 7; k++) c = (c << 1) | bit();
    }
    chars.push(c);
    prev = c;
  }
  return String.fromCharCode(...chars);
}

const u16 = (b: Uint8Array, o: number): number => atIndex(b, o) | (atIndex(b, o + 1) << 8);
const u32 = (b: Uint8Array, o: number): number => (u16(b, o) | (u16(b, o + 2) << 16)) >>> 0;

/**
 * Decodes one 8 KB block. A block that is not a data page (the header,
 * index and directory blocks) is reported with the first check it fails:
 * the ZIP, the item count, the section lengths, the runs' item total, and
 * the columns' value counts must all agree, so an index block cannot pass.
 */
export function decodePage(block: Uint8Array, page: number): GhpPage {
  if (block.length !== PAGE_BYTES) return { ok: false, reason: "short block" };
  const zip = u32(block, 0);
  const count = u16(block, 4);
  if (zip === 0 || zip > 99999) return { ok: false, reason: "no ZIP" };
  if (count === 0) return { ok: false, reason: "no items" };
  const len: number[] = [];
  for (let i = 0; i < SECTIONS; i++) len.push(u16(block, 6 + 2 * i));
  const at: number[] = [ITEMS_AT];
  for (const l of len) at.push(atIndex(at, at.length - 1) + l);
  const namesAt = atIndex(at, SECTIONS);
  if (namesAt > PAGE_BYTES) return { ok: false, reason: "sections overrun the page" };
  if (len[0] === 0 || atIndex(len, 0) % 6 !== 0) return { ok: false, reason: "no item runs" };
  for (let i = 5; i < 14; i++)
    if (len[i]) return { ok: false, reason: `section ${String(i)} used` };
  const runs = atIndex(len, 0) / 6;
  let items = 0;
  let points = 0;
  let ranges = 0;
  for (let r = 0; r < runs; r++) {
    const o = ITEMS_AT + 6 * r;
    const d = u32(block, o);
    const n = d & 0xf;
    items += n;
    points += n * atIndex(block, o + 4);
    ranges += n * ((d >>> 15) & 0x3f);
  }
  if (items !== count) return { ok: false, reason: "runs disagree with the item count" };
  if (ranges > 0 && (!len[3] || !len[4]))
    return { ok: false, reason: "ranges without address sections" };
  // Section 14: the page's ZIP codes in item order, (u32 ZIP, u16 items, u16).
  if (len[14] === 0 || atIndex(len, 14) % 8 !== 0) return { ok: false, reason: "no ZIP list" };
  const zips: number[] = [];
  for (let k = 0; k < atIndex(len, 14) / 8; k++) {
    const z = u32(block, atIndex(at, 14) + 8 * k);
    const n = u16(block, atIndex(at, 14) + 8 * k + 4);
    for (let j = 0; j < n; j++) zips.push(z);
  }
  if (zips.length !== count || zips[0] !== zip)
    return { ok: false, reason: "ZIP list disagrees with the items" };
  const ys = decodeColumn(block.subarray(atIndex(at, 1), atIndex(at, 2)), points);
  const xs = decodeColumn(block.subarray(atIndex(at, 2), atIndex(at, 3)), points);
  const from = decodeColumn(block.subarray(atIndex(at, 3), atIndex(at, 4)), ranges);
  const to = decodeColumn(block.subarray(atIndex(at, 4), atIndex(at, 5)), ranges);
  const names = block.subarray(namesAt);
  const out: GhpItem[] = [];
  let pi = 0;
  let ai = 0;
  for (let r = 0; r < runs; r++) {
    const o = ITEMS_AT + 6 * r;
    const d = u32(block, o);
    const npts = atIndex(block, o + 4);
    const dirs = atIndex(block, o + 5);
    const name = decodeName(names, (d >>> 4) & 0x7ff);
    const nranges = (d >>> 15) & 0x3f;
    for (let k = 0; k < (d & 0xf); k++) {
      const pts: [number, number][] = [];
      for (let j = 0; j < npts; j++) pts.push([atIndex(xs, pi + j), atIndex(ys, pi + j)]);
      pi += npts;
      const rs: GhpItem["ranges"] = [];
      for (let j = 0; j < nranges; j++) {
        const f = atIndex(from, ai + j);
        rs.push({ side: f & 1 ? "L" : "R", from: f >> 1, to: atIndex(to, ai + j) });
      }
      ai += nranges;
      out.push({
        zip: atIndex(zips, out.length),
        page,
        item: out.length,
        name,
        type: (d >>> 21) & 0x3f,
        dirp: dirs & 2 ? dirs >> 5 : -1,
        dirs: dirs & 1 ? (dirs >> 2) & 7 : -1,
        cls: (d >>> 27) & 0xf,
        pts,
        ranges: rs,
      });
    }
  }
  return { ok: true, zip, items: out };
}
