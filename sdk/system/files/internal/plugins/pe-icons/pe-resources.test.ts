import { required as requireFixture } from "../../../../../std/testing/required.ts";
import { describe, test, expect } from "bun:test";
import { peIcon, peInfo, decodeIcoFile, decodeIconImage } from "./pe-resources.ts";

// ── synthetic builders (little-endian) ───────────────────────────────

function w16(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff;
  b[o + 1] = (v >> 8) & 0xff;
}
function w32(b: Uint8Array, o: number, v: number): void {
  b[o] = v & 0xff;
  b[o + 1] = (v >> 8) & 0xff;
  b[o + 2] = (v >> 16) & 0xff;
  b[o + 3] = (v >> 24) & 0xff;
}

// A 4×4 32bpp BGRA DIB icon image (solid opaque red), with AND mask.
function dib4x4(): Uint8Array {
  const w = 4;
  const h = 4;
  const xorStride = w * 4;
  const andStride = Math.ceil(w / 32) * 4;
  const out = new Uint8Array(40 + xorStride * h + andStride * h);
  w32(out, 0, 40); // biSize
  w32(out, 4, w);
  w32(out, 8, h * 2); // stacked XOR+AND
  w16(out, 12, 1); // planes
  w16(out, 14, 32); // bpp
  w32(out, 16, 0); // BI_RGB
  for (let i = 0; i < w * h; i++) {
    const o = 40 + i * 4;
    out[o] = 0x00; // B
    out[o + 1] = 0x00; // G
    out[o + 2] = 0xff; // R
    out[o + 3] = 0xff; // A
  }
  return out;
}

// Minimal PE32: DOS stub, PE header, one ".rsrc" section holding the
// 3-level resource tree with RT_GROUP_ICON(14) and RT_ICON(3, id 1).
function buildPe(): Uint8Array {
  const dibBytes = dib4x4();

  // ── resource section content, laid out by hand ──
  // root dir (2 entries) → per-type dirs → per-name dirs → data entries
  // → GRPICONDIR + DIB payload.
  const root = 0;
  const typeIconDir = 16 + 2 * 8; // after root header+entries
  const typeGroupDir = typeIconDir + 16 + 8;
  const langIconDir = typeGroupDir + 16 + 8;
  const langGroupDir = langIconDir + 16 + 8;
  const dataIcon = langGroupDir + 16 + 8;
  const dataGroup = dataIcon + 16;
  const groupPayload = dataGroup + 16;
  const groupSize = 6 + 14;
  const dibPayload = groupPayload + groupSize;
  const rsrcSize = dibPayload + dibBytes.length;

  const RSRC_RVA = 0x2000;
  const rsrc = new Uint8Array(rsrcSize);
  const dirHeader = (off: number, idEntries: number): void => {
    w16(rsrc, off + 14, idEntries);
  };
  const dirEntry = (off: number, id: number, target: number, isDir: boolean): void => {
    w32(rsrc, off, id);
    w32(rsrc, off + 4, isDir ? target | 0x80000000 : target);
  };
  // root: RT_ICON(3) + RT_GROUP_ICON(14)
  dirHeader(root, 2);
  dirEntry(root + 16, 3, typeIconDir, true);
  dirEntry(root + 24, 14, typeGroupDir, true);
  // type dirs: one name each (icon id 1, group id 100)
  dirHeader(typeIconDir, 1);
  dirEntry(typeIconDir + 16, 1, langIconDir, true);
  dirHeader(typeGroupDir, 1);
  dirEntry(typeGroupDir + 16, 100, langGroupDir, true);
  // lang dirs: one entry each → data entries
  dirHeader(langIconDir, 1);
  dirEntry(langIconDir + 16, 0x409, dataIcon, false);
  dirHeader(langGroupDir, 1);
  dirEntry(langGroupDir + 16, 0x409, dataGroup, false);
  // data entries: RVA + size
  w32(rsrc, dataIcon, RSRC_RVA + dibPayload);
  w32(rsrc, dataIcon + 4, dibBytes.length);
  w32(rsrc, dataGroup, RSRC_RVA + groupPayload);
  w32(rsrc, dataGroup + 4, groupSize);
  // GRPICONDIR: one 4×4 32bpp member → resource id 1
  w16(rsrc, groupPayload + 2, 1); // type icon
  w16(rsrc, groupPayload + 4, 1); // count
  rsrc[groupPayload + 6] = 4; // w
  rsrc[groupPayload + 7] = 4; // h
  w16(rsrc, groupPayload + 12, 32); // bitcount
  w32(rsrc, groupPayload + 14, dibBytes.length);
  w16(rsrc, groupPayload + 18, 1); // → RT_ICON id 1
  rsrc.set(dibBytes, dibPayload);

  // ── file layout: 0x0 DOS, 0x80 PE, 0x200 raw .rsrc ──
  const RSRC_RAW = 0x200;
  const out = new Uint8Array(RSRC_RAW + rsrcSize);
  out[0] = 0x4d;
  out[1] = 0x5a; // MZ
  w32(out, 0x3c, 0x80); // e_lfanew
  const pe = 0x80;
  w32(out, pe, 0x00004550); // PE\0\0
  const coff = pe + 4;
  w16(out, coff, 0x014c); // machine x86
  w16(out, coff + 2, 1); // one section
  const OPT_SIZE = 224; // standard PE32 optional header
  w16(out, coff + 16, OPT_SIZE);
  const opt = coff + 20;
  w16(out, opt, 0x10b); // PE32
  out[opt + 2] = 6; // linker 6.0
  w16(out, opt + 68, 2); // subsystem: Windows GUI
  w32(out, opt + 92, 16); // number of data directories
  w32(out, opt + 96 + 2 * 8, RSRC_RVA); // resource dir RVA
  w32(out, opt + 96 + 2 * 8 + 4, rsrcSize);
  // section header
  const so = opt + OPT_SIZE;
  w32(out, so + 8, rsrcSize); // virtual size
  w32(out, so + 12, RSRC_RVA); // virtual address
  w32(out, so + 16, rsrcSize); // raw size
  w32(out, so + 20, RSRC_RAW); // raw pointer
  out.set(rsrc, RSRC_RAW);
  return out;
}

function buildIco(): Uint8Array {
  const dib = dib4x4();
  const out = new Uint8Array(6 + 16 + dib.length);
  w16(out, 2, 1); // type
  w16(out, 4, 1); // count
  out[6] = 4;
  out[7] = 4;
  w16(out, 12, 32);
  w32(out, 14, dib.length);
  w32(out, 18, 6 + 16);
  out.set(dib, 6 + 16);
  return out;
}

describe("peInfo", () => {
  test("reads machine/subsystem/linker from a synthetic PE", () => {
    const info = requireFixture(
      peInfo(buildPe()),
      "pe-resources.test.ts:144: expected peInfo(buildPe())",
    );
    expect(info.machine).toBe(0x014c);
    expect(info.subsystem).toBe(2);
    expect(info.linkerMajor).toBe(6);
  });
  test("rejects non-PE bytes", () => {
    expect(peInfo(new Uint8Array(128))).toBeNull();
    const mzOnly = new Uint8Array(128);
    mzOnly[0] = 0x4d;
    mzOnly[1] = 0x5a;
    expect(peInfo(mzOnly)).toBeNull();
  });
});

describe("peIcon", () => {
  test("walks the resource tree to the group's member and decodes it", () => {
    const res = peIcon(buildPe());
    expect(res && "image" in res).toBe(true);
    const img = (res as { image: { width: number; rgba: Uint8ClampedArray } }).image;
    expect(img.width).toBe(4);
    // solid opaque red
    expect([img.rgba[0], img.rgba[1], img.rgba[2], img.rgba[3]]).toEqual([255, 0, 0, 255]);
  });
});

describe("decodeIcoFile / decodeIconImage", () => {
  test("standalone .ico decodes the same DIB", () => {
    const res = decodeIcoFile(buildIco());
    expect(res && "image" in res).toBe(true);
    const img = (res as { image: { rgba: Uint8ClampedArray } }).image;
    expect(img.rgba[0]).toBe(255);
    expect(img.rgba[3]).toBe(255);
  });
  test("embedded PNG passes through", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const res = decodeIconImage(png);
    expect(res && "png" in res).toBe(true);
  });
  test("garbage declines", () => {
    expect(decodeIcoFile(new Uint8Array(32))).toBeNull();
    expect(decodeIconImage(new Uint8Array(16))).toBeNull();
  });
});
