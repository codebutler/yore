// codec.ts — byte-level primitives shared by every v3 ("street") disc file.
//
// Varints use arithmetic, not bitwise ops, so they are exact to 2^53 (a
// signed value to 2^52 in magnitude). Every v3 file starts with a 12-byte
// header: 4-byte magic, u32 LE version, u8 codec (0 = deflate-raw), 3 zero
// bytes. Encoders take a `Deflate` function (the build supplies node:zlib);
// readers inflate with DecompressionStream. This module loads headless.

import { atIndex } from "../must.ts";
import { douglasPeucker } from "./simplify.ts";

export const STREET_FORMAT_VERSION = 3;
export const CODEC_DEFLATE_RAW = 0;
export type Deflate = (bytes: Uint8Array) => Uint8Array;

const HEADER_BYTES = 12;

/** Growable output buffer with varint writers. */
export class ByteWriter {
  #buf = new Uint8Array(256);
  #len = 0;

  #room(n: number): void {
    if (this.#len + n <= this.#buf.length) return;
    let cap = this.#buf.length;
    while (cap < this.#len + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.#buf.subarray(0, this.#len));
    this.#buf = next;
  }

  /** An unsigned integer, 0 ≤ n ≤ 2^53 − 1. */
  uvarint(n: number): this {
    if (!Number.isSafeInteger(n) || n < 0)
      throw new RangeError(`uvarint: ${String(n)} is not a non-negative safe integer`);
    this.#room(8);
    while (n >= 128) {
      this.#buf[this.#len++] = (n % 128) + 128;
      n = Math.floor(n / 128);
    }
    this.#buf[this.#len++] = n;
    return this;
  }

  /** A signed integer, zigzag-coded; |n| ≥ 2^52 throws. */
  svarint(n: number): this {
    if (!Number.isInteger(n) || Math.abs(n) >= 2 ** 52)
      throw new RangeError(`svarint: ${String(n)} is not an integer with |n| < 2^52`);
    return this.uvarint(n >= 0 ? n * 2 : -n * 2 - 1);
  }

  /** One byte, 0..255; anything else throws. */
  u8(n: number): this {
    if (!Number.isInteger(n) || n < 0 || n > 255)
      throw new RangeError(`u8: ${String(n)} is not 0..255`);
    this.#room(1);
    this.#buf[this.#len++] = n;
    return this;
  }

  bytes(b: Uint8Array): this {
    this.#room(b.length);
    this.#buf.set(b, this.#len);
    this.#len += b.length;
    return this;
  }

  finish(): Uint8Array {
    return this.#buf.slice(0, this.#len);
  }
}

/** Cursor over a buffer; an overrun throws `<what>: truncated`. */
export class ByteReader {
  #b: Uint8Array;
  #what: string;
  #p = 0;

  constructor(b: Uint8Array, what: string) {
    this.#b = b;
    this.#what = what;
  }

  get done(): boolean {
    return this.#p >= this.#b.length;
  }

  #next(): number {
    const v = this.#b[this.#p];
    if (v === undefined) throw new Error(`${this.#what}: truncated`);
    this.#p++;
    return v;
  }

  uvarint(): number {
    let n = 0;
    let mul = 1;
    for (;;) {
      const v = this.#next();
      n += (v % 128) * mul;
      if (n > Number.MAX_SAFE_INTEGER) throw new Error(`${this.#what}: varint exceeds 2^53 - 1`);
      if (v < 128) return n;
      mul *= 128;
      if (mul > 2 ** 56) throw new Error(`${this.#what}: varint too long`);
    }
  }

  svarint(): number {
    const z = this.uvarint();
    return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
  }

  u8(): number {
    return this.#next();
  }

  /** The next n bytes as a VIEW of the underlying buffer (not a copy). */
  bytes(n: number): Uint8Array {
    if (!Number.isInteger(n) || n < 0)
      throw new RangeError(`${this.#what}: bad byte count ${String(n)}`);
    if (this.#p + n > this.#b.length) throw new Error(`${this.#what}: truncated`);
    const out = this.#b.subarray(this.#p, this.#p + n);
    this.#p += n;
    return out;
  }
}

/** The 12-byte v3 file header. */
export function writeStreetHeader(magic: string, codec: number = CODEC_DEFLATE_RAW): Uint8Array {
  if (magic.length !== 4) throw new Error(`header: magic ${magic} is not 4 characters`);
  if (!Number.isInteger(codec) || codec < 0 || codec > 255)
    throw new RangeError(`header: codec ${String(codec)} is not 0..255`);
  const out = new Uint8Array(HEADER_BYTES);
  for (let i = 0; i < 4; i++) out[i] = magic.charCodeAt(i);
  new DataView(out.buffer).setUint32(4, STREET_FORMAT_VERSION, true);
  out[8] = codec;
  return out;
}

export function readStreetHeader(head: Uint8Array, magic: string, what: string): { codec: number } {
  if (head.length < HEADER_BYTES) throw new Error(`${what}: truncated`);
  let got = "";
  for (let i = 0; i < 4; i++) got += String.fromCharCode(atIndex(head, i));
  if (got !== magic) throw new Error(`${what}: magic ${got} is not ${magic}`);
  const version = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(4, true);
  if (version !== STREET_FORMAT_VERSION)
    throw new Error(`${what}: version ${String(version)} is not ${String(STREET_FORMAT_VERSION)}`);
  const codec = atIndex(head, 8);
  if (codec !== CODEC_DEFLATE_RAW)
    throw new Error(`${what}: codec ${String(codec)} is not supported`);
  for (let i = 9; i < HEADER_BYTES; i++)
    if (atIndex(head, i) !== 0) throw new Error(`${what}: reserved header bytes are not zero`);
  return { codec };
}

/** Inflate a deflate-raw block. */
export async function inflateRaw(src: Uint8Array | Blob): Promise<Uint8Array> {
  const blob = src instanceof Blob ? src : new Blob([src as BlobPart]);
  const stream = blob.stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** `length` bytes of `blob` at `offset`; a range past its end throws naming `what` (Blob.slice would silently return short). */
export async function readRange(
  blob: Blob,
  offset: number,
  length: number,
  what: string,
): Promise<Uint8Array> {
  if (offset < 0 || length < 0 || offset + length > blob.size)
    throw new Error(
      `${what}: bytes ${String(offset)}..${String(offset + length)} are past the end (${String(blob.size)} bytes)`,
    );
  return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
}

/** `inflateRaw`, its bare failures prefixed with `what`. */
export async function inflateNamed(src: Uint8Array, what: string): Promise<Uint8Array> {
  try {
    return await inflateRaw(src);
  } catch (e) {
    throw new Error(`${what}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/** Whether tile (tx, ty) lies on `hilbertIndex`'s grid. */
export function onHilbertGrid(tx: number, ty: number): boolean {
  const n = 1 << HILBERT_ORDER;
  const x = tx + HILBERT_OFFSET;
  const y = ty + HILBERT_OFFSET;
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < n && y < n;
}

/** Tile coordinates are offset by this before Hilbert indexing (west of 0 is negative). */
export const HILBERT_OFFSET = 4096;
export const HILBERT_ORDER = 13;

/** Position of tile (tx, ty) along a Hilbert curve over the offset 8192 × 8192 grid. */
export function hilbertIndex(tx: number, ty: number): number {
  const n = 1 << HILBERT_ORDER;
  let x = tx + HILBERT_OFFSET;
  let y = ty + HILBERT_OFFSET;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= n || y >= n)
    throw new RangeError(`hilbertIndex: tile ${String(tx)},${String(ty)} is outside the grid`);
  let d = 0;
  for (let s = n >> 1; s > 0; s >>= 1) {
    const rx = (x & s) > 0 ? 1 : 0;
    const ry = (y & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        x = s - 1 - x;
        y = s - 1 - y;
      }
      const t = x;
      x = y;
      y = t;
    }
  }
  return d;
}

/**
 * Interleave two 12-bit coordinates (x in the even bits) into a Morton key.
 * Domain 0..4095, made for a tile's offset within its 0.5° bucket (10 tiles
 * wide) and similar small grids; it takes no HILBERT_OFFSET, so a caller with
 * whole-country tile coordinates must reduce them first.
 */
export function mortonKey(x: number, y: number): number {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= 4096 || y >= 4096)
    throw new RangeError(`mortonKey: ${String(x)},${String(y)} is outside 0..4095`);
  let k = 0;
  for (let i = 0; i < 12; i++) k += (((x >> i) & 1) + 2 * ((y >> i) & 1)) * 4 ** i;
  return k;
}

export const CHAIN_ID_STRIDE = 65536;

/** A chain's id: its tile's index in directory order, then its index in the tile. */
export function chainId(tileIndex: number, i: number): number {
  if (!Number.isInteger(tileIndex) || tileIndex < 0)
    throw new RangeError(`chainId: tile index ${String(tileIndex)} is not a non-negative integer`);
  if (!Number.isInteger(i) || i < 0 || i >= CHAIN_ID_STRIDE)
    throw new RangeError(
      `chainId: index ${String(i)} is outside 0..${String(CHAIN_ID_STRIDE - 1)}`,
    );
  return tileIndex * CHAIN_ID_STRIDE + i;
}

export function splitChainId(id: number): [number, number] {
  const i = id % CHAIN_ID_STRIDE;
  return [(id - i) / CHAIN_ID_STRIDE, i];
}

/**
 * A line's points at one level: Douglas–Peucker at `meters`, then each point
 * as its q cell floor(µdeg / q), consecutive repeats dropped. Both end points
 * are kept, even when the line collapses into one q cell. Shared by
 * lines.bin and history.bin.
 */
export function levelPoints(
  pts: [number, number][],
  meters: number,
  q: number,
): [number, number][] {
  const dp = douglasPeucker(pts, meters);
  const cells = dp.map((p): [number, number] => [Math.floor(p[0] / q), Math.floor(p[1] / q)]);
  const last = cells.length - 1;
  const out: [number, number][] = [atIndex(cells, 0)];
  for (let i = 1; i < last; i++) {
    const c = atIndex(cells, i);
    const prev = atIndex(out, out.length - 1);
    if (c[0] !== prev[0] || c[1] !== prev[1]) out.push(c);
  }
  if (out.length > 1) {
    const tail = atIndex(out, out.length - 1);
    const end = atIndex(cells, last);
    if (tail[0] === end[0] && tail[1] === end[1]) out.pop();
  }
  out.push(atIndex(cells, last));
  return out;
}

/** A u64 little-endian, exact to 2^53. */
export function putU64(v: DataView, at: number, n: number): void {
  v.setUint32(at, n % 2 ** 32, true);
  v.setUint32(at + 4, Math.floor(n / 2 ** 32), true);
}

export function getU64(v: DataView, at: number): number {
  return v.getUint32(at, true) + v.getUint32(at + 4, true) * 2 ** 32;
}

/**
 * Run `fn` over a ByteReader; any fault is rethrown prefixed with `what`,
 * unless it already names `file` (a cell, a section of it).
 */
export function parseNamed<T>(
  raw: Uint8Array,
  what: string,
  file: string,
  fn: (r: ByteReader) => T,
): T {
  const r = new ByteReader(raw, what);
  let out: T;
  try {
    out = fn(r);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(msg.startsWith(file) ? msg : `${what}: ${msg}`, { cause: e });
  }
  if (!r.done) throw new Error(`${what}: trailing bytes`);
  return out;
}
