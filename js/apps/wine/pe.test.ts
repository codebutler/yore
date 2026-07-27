import { describe, expect, test } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { detectRequiredDlls, sniffExeKind } from "./pe.ts";

function mz(eLfanew: number, size = 0x100): Uint8Array {
  const b = new Uint8Array(size);
  b[0] = 0x4d; // M
  b[1] = 0x5a; // Z
  b[0x3c] = eLfanew & 0xff;
  b[0x3d] = (eLfanew >> 8) & 0xff;
  b[0x3e] = (eLfanew >> 16) & 0xff;
  b[0x3f] = (eLfanew >> 24) & 0xff;
  return b;
}

function writeU32(b: Uint8Array, off: number, v: number): void {
  b[off] = v & 0xff;
  b[off + 1] = (v >>> 8) & 0xff;
  b[off + 2] = (v >>> 16) & 0xff;
  b[off + 3] = (v >>> 24) & 0xff;
}

function writeU16(b: Uint8Array, off: number, v: number): void {
  b[off] = v & 0xff;
  b[off + 1] = (v >>> 8) & 0xff;
}

/** Minimal PE32 with one import DLL name for detectRequiredDlls coverage. */
function peWithImport(dllName: string): Uint8Array {
  const peOff = 0x80;
  const optSize = 0xe0;
  const secOff = peOff + 24 + optSize;
  const nameBytes = new TextEncoder().encode(dllName + "\0");
  // Layout: headers … section @ 0x200, import desc @ 0x200, name @ 0x220
  const b = new Uint8Array(0x280);
  b[0] = 0x4d;
  b[1] = 0x5a;
  writeU32(b, 0x3c, peOff);
  b[peOff] = 0x50;
  b[peOff + 1] = 0x45;
  writeU16(b, peOff + 6, 1); // NumberOfSections
  writeU16(b, peOff + 20, optSize);
  writeU16(b, peOff + 24, 0x10b); // PE32
  writeU32(b, peOff + 128, 0x1000); // Import Directory RVA
  // .idata section: VA 0x1000, raw 0x200
  writeU32(b, secOff + 12, 0x1000);
  writeU32(b, secOff + 16, 0x80);
  writeU32(b, secOff + 20, 0x200);
  // IMAGE_IMPORT_DESCRIPTOR: OriginalFirstThunk=0, TimeDateStamp=0, Forwarder=0,
  // Name RVA = 0x1020, FirstThunk=0 — terminator follows
  writeU32(b, 0x200 + 12, 0x1020);
  b.set(nameBytes, 0x220);
  return b;
}

describe("sniffExeKind", () => {
  test("Win32 PE", () => {
    const b = mz(0x80);
    b[0x80] = 0x50; // P
    b[0x81] = 0x45; // E
    expect(sniffExeKind(b)).toBe("pe");
  });

  test("plain DOS MZ (no PE signature)", () => {
    expect(sniffExeKind(mz(0))).toBe("dos");
  });

  test("NE (Win3.x) counts as dos", () => {
    const b = mz(0x80);
    b[0x80] = 0x4e; // N
    b[0x81] = 0x45; // E
    expect(sniffExeKind(b)).toBe("dos");
  });

  test("e_lfanew out of bounds is dos, not a crash", () => {
    expect(sniffExeKind(mz(0xffffff0))).toBe("dos");
  });

  test("not an MZ file", () => {
    expect(sniffExeKind(new Uint8Array([0x7f, 0x45, 0x4c, 0x46]))).toBe("unknown");
    expect(sniffExeKind(new Uint8Array(8))).toBe("unknown");
  });
});

describe("detectRequiredDlls", () => {
  test("reads import DLL names from a minimal PE", () => {
    expect(detectRequiredDlls(peWithImport("Mfc42.dll"))).toEqual(["mfc42.dll"]);
  });

  test("non-PE returns empty", () => {
    expect(detectRequiredDlls(mz(0))).toEqual([]);
  });

  test("real wordpad.exe lists mfc42 when fixture present", () => {
    const path = "/tmp/wine-bins/wordpad.exe";
    if (!existsSync(path)) return;
    const names = detectRequiredDlls(new Uint8Array(readFileSync(path)));
    expect(names).toContain("mfc42.dll");
    expect(names).toContain("msvcrt.dll");
  });
});
