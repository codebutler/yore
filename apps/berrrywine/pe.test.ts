import { describe, expect, test } from "bun:test";
import { sniffExeKind } from "./pe.ts";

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

  test("NE (Win16) is a Windows program berrry-wine runs", () => {
    const b = mz(0x80);
    b[0x80] = 0x4e; // N
    b[0x81] = 0x45; // E
    expect(sniffExeKind(b)).toBe("ne");
  });

  test("LE (OS/2, VxD) stays dos", () => {
    const b = mz(0x80);
    b[0x80] = 0x4c; // L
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
