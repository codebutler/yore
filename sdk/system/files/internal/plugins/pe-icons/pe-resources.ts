// PE (.exe/.dll/.scr) resource-section walking + icon extraction, and
// the shared ICO/DIB pixel decoder that standalone `.ico` files reuse.
// The generality proof for the VFS plugin architecture: zero shared
// code with the classic-mac plugin, same seams
// (docs/classic-mac-vfs-plugin-plan.md).
//
// Pure leaf — no DOM, no VFS imports; bun-tested against a synthetic
// PE built by its own test. Little-endian throughout (x86 heritage),
// unlike the Mac parsers.
//
// Walk: MZ header (`e_lfanew` @0x3C) → "PE\0\0" → COFF header →
// optional header (magic 0x10B PE32 / 0x20B PE32+) → data directory
// [2] = resources → section headers map the resource RVA to a file
// offset → the 3-level resource tree (type → name/id → language) →
// RT_GROUP_ICON (14) picks a member → RT_ICON (3) holds the pixels
// (a headerless DIB, or an embedded PNG on Vista+ icons).

export interface PeInfo {
  machine: number;
  subsystem: number;
  linkerMajor: number;
  linkerMinor: number;
}

export interface RgbaImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
}

const RT_ICON = 3;
const RT_GROUP_ICON = 14;

function byteAt(bytes: Uint8Array, offset: number): number {
  const byte = bytes[offset];
  if (byte === undefined) throw new RangeError(`PE image byte ${String(offset)} is missing`);
  return byte;
}

function u16(b: Uint8Array, o: number): number {
  return byteAt(b, o) | (byteAt(b, o + 1) << 8);
}
function u32(b: Uint8Array, o: number): number {
  return (
    (byteAt(b, o) |
      (byteAt(b, o + 1) << 8) |
      (byteAt(b, o + 2) << 16) |
      (byteAt(b, o + 3) << 24)) >>>
    0
  );
}

interface Section {
  virtualAddress: number;
  virtualSize: number;
  rawPointer: number;
  rawSize: number;
}

interface PeLayout {
  info: PeInfo;
  sections: Section[];
  resourceRva: number;
}

function rvaToOffset(sections: Section[], rva: number): number | null {
  for (const s of sections) {
    if (rva >= s.virtualAddress && rva < s.virtualAddress + Math.max(s.virtualSize, s.rawSize)) {
      return s.rawPointer + (rva - s.virtualAddress);
    }
  }
  return null;
}

function parsePeLayout(b: Uint8Array): PeLayout | null {
  if (b.length < 0x40 || byteAt(b, 0) !== 0x4d || byteAt(b, 1) !== 0x5a) return null; // "MZ"
  const peOff = u32(b, 0x3c);
  if (peOff + 24 > b.length) return null;
  if (u32(b, peOff) !== 0x00004550) return null; // "PE\0\0"
  const coff = peOff + 4;
  const machine = u16(b, coff);
  const numSections = u16(b, coff + 2);
  const optSize = u16(b, coff + 16);
  const opt = coff + 20;
  if (opt + optSize > b.length || optSize < 96) return null;
  const magic = u16(b, opt);
  const pe32plus = magic === 0x20b;
  if (magic !== 0x10b && !pe32plus) return null;
  const subsystem = u16(b, opt + 68);
  // Data directory: offset 96 (PE32) / 112 (PE32+); entry 2 = resources.
  const ddOff = opt + (pe32plus ? 112 : 96);
  const numDirs = u32(b, opt + (pe32plus ? 108 : 92));
  if (numDirs < 3) return null;
  const resourceRva = u32(b, ddOff + 2 * 8);
  if (!resourceRva) return null;
  const sections: Section[] = [];
  let so = opt + optSize;
  for (let i = 0; i < numSections && so + 40 <= b.length; i++, so += 40) {
    sections.push({
      virtualSize: u32(b, so + 8),
      virtualAddress: u32(b, so + 12),
      rawSize: u32(b, so + 16),
      rawPointer: u32(b, so + 20),
    });
  }
  return {
    info: {
      machine,
      subsystem,
      linkerMajor: byteAt(b, opt + 2),
      linkerMinor: byteAt(b, opt + 3),
    },
    sections,
    resourceRva,
  };
}

// Walk one resource directory level, returning [{ id, entryOffset }]
// where entryOffset points at either a subdirectory or a data entry
// (high bit of the raw offset distinguishes).
function dirEntries(
  b: Uint8Array,
  resBase: number,
  dirOff: number,
): { id: number; offset: number; isDir: boolean }[] {
  const abs = resBase + dirOff;
  if (abs + 16 > b.length) return [];
  const named = u16(b, abs + 12);
  const idCount = u16(b, abs + 14);
  const out: { id: number; offset: number; isDir: boolean }[] = [];
  for (let i = 0; i < named + idCount; i++) {
    const eo = abs + 16 + i * 8;
    if (eo + 8 > b.length) break;
    const id = u32(b, eo);
    const raw = u32(b, eo + 4);
    out.push({ id: id & 0x7fffffff, offset: raw & 0x7fffffff, isDir: !!(raw & 0x80000000) });
  }
  return out;
}

// Resolve type/anyName/anyLang → resource bytes.
function resourceBytes(b: Uint8Array, layout: PeLayout, typeId: number, nameId?: number) {
  const resBase = rvaToOffset(layout.sections, layout.resourceRva);
  if (resBase == null) return null;
  const types = dirEntries(b, resBase, 0);
  const type = types.find((t) => t.id === typeId && t.isDir);
  if (!type) return null;
  const names = dirEntries(b, resBase, type.offset);
  const name = nameId != null ? names.find((n) => n.id === nameId) : names[0];
  if (!name) return null;
  let dataEntryOff = name.offset;
  if (name.isDir) {
    const langs = dirEntries(b, resBase, name.offset);
    if (!langs.length) return null;
    const language = langs[0];
    if (!language) return null;
    dataEntryOff = language.offset;
    if (language.isDir) return null; // deeper than the spec's 3 levels
  }
  const de = resBase + dataEntryOff;
  if (de + 16 > b.length) return null;
  const rva = u32(b, de);
  const size = u32(b, de + 4);
  const off = rvaToOffset(layout.sections, rva);
  if (off == null || off + size > b.length) return null;
  return b.subarray(off, off + size);
}

// GRPICONDIR: reserved(2) type(2) count(2), then 14-byte entries:
// w(1) h(1) colors(1) reserved(1) planes(2) bitcount(2) size(4) resId(2).
function pickGroupMember(group: Uint8Array): { resId: number } | null {
  if (group.length < 6) return null;
  const count = u16(group, 4);
  let best: { resId: number; score: number } | null = null;
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 14;
    if (o + 14 > group.length) break;
    const w = byteAt(group, o) || 256;
    const bits = u16(group, o + 6) || 32;
    // Prefer the largest ≤48px, highest bit depth; penalize oversize.
    const sizeScore = w <= 48 ? w : 48 - (w - 48) / 16;
    const score = sizeScore * 100 + bits;
    if (!best || score > best.score) best = { resId: u16(group, o + 12), score };
  }
  return best ? { resId: best.resId } : null;
}

// ── ICO / DIB pixel decoding (shared with standalone .ico) ──────────

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

function isPng(b: Uint8Array): boolean {
  return b.length > 4 && PNG_MAGIC.every((v, i) => byteAt(b, i) === v);
}

/**
 * Decode one icon image: either an embedded PNG (returned as-is for the
 * caller to hand to an <img>) or a headerless DIB
 * (BITMAPINFOHEADER + palette + XOR pixels + AND mask) decoded to RGBA.
 */
export function decodeIconImage(
  bytes: Uint8Array,
): { png: Uint8Array } | { image: RgbaImage } | null {
  if (isPng(bytes)) return { png: bytes };
  if (bytes.length < 40) return null;
  const headerSize = u32(bytes, 0);
  if (headerSize < 40) return null;
  const width = u32(bytes, 4) | 0;
  const fullHeight = u32(bytes, 8) | 0; // XOR + AND stacked → 2× height
  const height = fullHeight >> 1;
  const bits = u16(bytes, 14);
  const compression = u32(bytes, 16);
  if (compression !== 0) return null; // BI_RGB only
  if (width <= 0 || height <= 0 || width > 256 || height > 256) return null;
  const paletteCount = bits <= 8 ? u32(bytes, 32) || 1 << bits : 0;
  const palette = headerSize;
  const xor = palette + paletteCount * 4;
  const xorStride = Math.ceil((width * bits) / 32) * 4;
  const andStride = Math.ceil(width / 32) * 4;
  const and = xor + xorStride * height;
  if (and + andStride * height > bytes.length) return null;

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y; // bottom-up
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let bch = 0;
      let a = 255;
      if (bits === 32) {
        const o = xor + srcY * xorStride + x * 4;
        bch = byteAt(bytes, o);
        g = byteAt(bytes, o + 1);
        r = byteAt(bytes, o + 2);
        a = byteAt(bytes, o + 3);
      } else if (bits === 24) {
        const o = xor + srcY * xorStride + x * 3;
        bch = byteAt(bytes, o);
        g = byteAt(bytes, o + 1);
        r = byteAt(bytes, o + 2);
      } else if (bits === 8 || bits === 4 || bits === 1) {
        const perByte = 8 / bits;
        const idxByte = byteAt(bytes, xor + srcY * xorStride + Math.floor(x / perByte));
        const shift = bits * (perByte - 1 - (x % perByte));
        const idx = (idxByte >> shift) & ((1 << bits) - 1);
        const p = palette + idx * 4;
        bch = byteAt(bytes, p);
        g = byteAt(bytes, p + 1);
        r = byteAt(bytes, p + 2);
      } else {
        return null;
      }
      if (bits !== 32) {
        const maskBit = (byteAt(bytes, and + srcY * andStride + (x >> 3)) >> (7 - (x & 7))) & 1;
        a = maskBit ? 0 : 255;
      }
      const di = (y * width + x) * 4;
      rgba[di] = r;
      rgba[di + 1] = g;
      rgba[di + 2] = bch;
      rgba[di + 3] = a;
    }
  }
  return { image: { width, height, rgba } };
}

// A 32bpp DIB can carry an all-zero alpha channel (pre-XP encoders) —
// then the AND mask is authoritative. Detect + repair.
function fixZeroAlpha(img: RgbaImage): RgbaImage {
  let any = false;
  for (let i = 3; i < img.rgba.length; i += 4) {
    if (img.rgba[i] !== 0) {
      any = true;
      break;
    }
  }
  if (!any) for (let i = 3; i < img.rgba.length; i += 4) img.rgba[i] = 255;
  return img;
}

/** Standalone .ico: ICONDIR → best entry → decodeIconImage. */
export function decodeIcoFile(b: Uint8Array): { png: Uint8Array } | { image: RgbaImage } | null {
  if (b.length < 6 || u16(b, 0) !== 0 || u16(b, 2) !== 1) return null;
  const count = u16(b, 4);
  let best: { off: number; size: number; score: number } | null = null;
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    if (o + 16 > b.length) break;
    const w = b[o] || 256;
    const bits = u16(b, o + 6) || 32;
    const size = u32(b, o + 8);
    const off = u32(b, o + 12);
    if (off + size > b.length) continue;
    const sizeScore = w <= 48 ? w : 48 - (w - 48) / 16;
    const score = sizeScore * 100 + bits;
    if (!best || score > best.score) best = { off, size, score };
  }
  if (!best) return null;
  const res = decodeIconImage(b.subarray(best.off, best.off + best.size));
  return res && "image" in res ? { image: fixZeroAlpha(res.image) } : res;
}

/** PE header info (machine/subsystem/linker) — Info-window content. */
export function peInfo(b: Uint8Array): PeInfo | null {
  return parsePeLayout(b)?.info ?? null;
}

/**
 * The executable's own icon: first RT_GROUP_ICON's best member →
 * RT_ICON bytes → decoded pixels (or embedded PNG).
 */
export function peIcon(b: Uint8Array): { png: Uint8Array } | { image: RgbaImage } | null {
  const layout = parsePeLayout(b);
  if (!layout) return null;
  const group = resourceBytes(b, layout, RT_GROUP_ICON);
  if (!group) return null;
  const member = pickGroupMember(group);
  if (!member) return null;
  const icon = resourceBytes(b, layout, RT_ICON, member.resId);
  if (!icon) return null;
  const res = decodeIconImage(icon);
  return res && "image" in res ? { image: fixZeroAlpha(res.image) } : res;
}
