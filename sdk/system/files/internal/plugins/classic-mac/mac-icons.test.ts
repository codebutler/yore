import { required as requireFixture } from "../../../../../std/testing/required.ts";
import { describe, test, expect } from "bun:test";
import { buildResourceFork, listResources, getResource } from "./resource-fork.ts";
import { decodeIconFamily, appIconFamilyId, resolveMacIcon, CUSTOM_ICON_ID } from "./mac-icons.ts";

// ── fixture helpers ──────────────────────────────────────────────────

// A 32×32 ICN# whose image is all-black with a mask covering the top
// half only (so alpha differs between halves).
function icn(): Uint8Array {
  const res = new Uint8Array(256);
  res.fill(0xff, 0, 128); // image: all black
  res.fill(0xff, 128, 128 + 64); // mask: top 16 rows opaque
  return res;
}

// An icl8 filled with palette index 255 (black in the 8-bit CLUT).
function icl8(index: number): Uint8Array {
  return new Uint8Array(1024).fill(index);
}

function fref(fileType: string, localIcon: number): Uint8Array {
  const b = new Uint8Array(7);
  for (let i = 0; i < 4; i++) b[i] = fileType.charCodeAt(i);
  b[4] = (localIcon >> 8) & 0xff;
  b[5] = localIcon & 0xff;
  b[6] = 0; // empty pascal-string filename
  return b;
}

// BNDL: owner 'Psyg' 128, two types: ICN# (local 0 → res 400),
// FREF (local 0 → res 401).
function bndl(): Uint8Array {
  const b = new Uint8Array(8 + (6 + 4) * 2);
  const put16 = (o: number, v: number) => {
    b[o] = (v >> 8) & 0xff;
    b[o + 1] = v & 0xff;
  };
  const putCC = (o: number, s: string) => {
    for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i);
  };
  putCC(0, "Psyg");
  put16(4, 128);
  put16(6, 1); // numTypes - 1 = 1 → 2 types
  putCC(8, "ICN#");
  put16(12, 0); // count-1
  put16(14, 0); // local 0
  put16(16, 400); // → resource 400
  putCC(18, "FREF");
  put16(22, 0);
  put16(24, 0); // local 0
  put16(26, 401); // → resource 401
  return b;
}

describe("resource fork round-trip", () => {
  test("build → list → get", () => {
    const fork = buildResourceFork([
      { type: "ICN#", id: 128, bytes: icn() },
      { type: "STR ", id: 0, bytes: new Uint8Array([5, 72, 101, 108, 108, 111]) },
    ]);
    const refs = requireFixture(
      listResources(fork),
      "mac-icons.test.ts:61: expected listResources(fork)",
    );
    expect(refs.length).toBe(2);
    expect(refs.map((r) => r.type).sort()).toEqual(["ICN#", "STR "]);
    expect(
      requireFixture(
        getResource(fork, "ICN#", 128),
        'mac-icons.test.ts:64: expected getResource(fork, "ICN#", 128)',
      ).length,
    ).toBe(256);
    expect(
      requireFixture(
        getResource(fork, "STR ", 0),
        'mac-icons.test.ts:65: expected getResource(fork, "STR ", 0)',
      )[0],
    ).toBe(5);
    expect(getResource(fork, "ICN#", 129)).toBeNull();
  });

  test("negative ids (custom icon) round-trip", () => {
    const fork = buildResourceFork([{ type: "icl8", id: CUSTOM_ICON_ID, bytes: icl8(255) }]);
    expect(
      requireFixture(
        getResource(fork, "icl8", CUSTOM_ICON_ID),
        'mac-icons.test.ts:71: expected getResource(fork, "icl8", CUSTOM_ICON_ID)',
      ).length,
    ).toBe(1024);
  });

  test("garbage is rejected, not thrown", () => {
    expect(listResources(new Uint8Array(8))).toBeNull();
    expect(listResources(new Uint8Array(64).fill(0xab))).toBeNull();
  });
});

describe("icon decoding", () => {
  test("ICN# 1-bit + mask → black pixels, split alpha", () => {
    const fork = buildResourceFork([{ type: "ICN#", id: 128, bytes: icn() }]);
    const icon = requireFixture(
      decodeIconFamily(fork, 128),
      "mac-icons.test.ts:83: expected decodeIconFamily(fork, 128)",
    );
    expect(icon.size).toBe(32);
    // top-left pixel: black, opaque
    expect([icon.rgba[0], icon.rgba[3]]).toEqual([0, 255]);
    // bottom-left pixel (row 31): black but masked out
    const p = 31 * 32 * 4;
    expect([icon.rgba[p], icon.rgba[p + 3]]).toEqual([0, 0]);
  });

  test("icl8 preferred over ICN#, uses ICN# mask", () => {
    // index 5 in the 8-bit CLUT is a color-cube entry (not white/black).
    const fork = buildResourceFork([
      { type: "ICN#", id: 128, bytes: icn() },
      { type: "icl8", id: 128, bytes: icl8(5) },
    ]);
    const icon = requireFixture(
      decodeIconFamily(fork, 128),
      "mac-icons.test.ts:98: expected decodeIconFamily(fork, 128)",
    );
    // Not pure black (a color-cube CLUT entry) and top half opaque.
    expect(icon.rgba[0] !== 0 || icon.rgba[1] !== 0 || icon.rgba[2] !== 0).toBe(true);
    expect(icon.rgba[3]).toBe(255);
  });

  test("8-bit CLUT endpoints: 0 is white, 255 is black", () => {
    const white = requireFixture(
      decodeIconFamily(buildResourceFork([{ type: "icl8", id: 1, bytes: icl8(0) }]), 1),
      'mac-icons.test.ts:105: expected decodeIconFamily( buildResourceFork([{ type: "icl8", id: 1, bytes: icl8(0) }]), 1, )',
    );
    expect([white.rgba[0], white.rgba[1], white.rgba[2]]).toEqual([255, 255, 255]);
    const black = requireFixture(
      decodeIconFamily(buildResourceFork([{ type: "icl8", id: 1, bytes: icl8(255) }]), 1),
      'mac-icons.test.ts:110: expected decodeIconFamily( buildResourceFork([{ type: "icl8", id: 1, bytes: icl8(255) }]), 1, )',
    );
    expect([black.rgba[0], black.rgba[1], black.rgba[2]]).toEqual([0, 0, 0]);
  });

  test("16px ics# fallback when no 32px family exists", () => {
    const small = new Uint8Array(64).fill(0xff);
    const fork = buildResourceFork([{ type: "ics#", id: 128, bytes: small }]);
    expect(
      requireFixture(
        decodeIconFamily(fork, 128),
        "mac-icons.test.ts:120: expected decodeIconFamily(fork, 128)",
      ).size,
    ).toBe(16);
  });
});

describe("app icon resolution", () => {
  test("BNDL/FREF routes APPL to the mapped family", () => {
    const fork = buildResourceFork([
      { type: "BNDL", id: 128, bytes: bndl() },
      { type: "FREF", id: 401, bytes: fref("APPL", 0) },
      { type: "ICN#", id: 400, bytes: icn() },
      { type: "ICN#", id: 128, bytes: icn() }, // decoy — BNDL must win
    ]);
    expect(appIconFamilyId(fork)).toBe(400);
  });

  test("falls back to family 128, then lowest id", () => {
    const with128 = buildResourceFork([
      { type: "ICN#", id: 300, bytes: icn() },
      { type: "ICN#", id: 128, bytes: icn() },
    ]);
    expect(appIconFamilyId(with128)).toBe(128);
    const without = buildResourceFork([
      { type: "ICN#", id: 300, bytes: icn() },
      { type: "ICN#", id: 250, bytes: icn() },
    ]);
    expect(appIconFamilyId(without)).toBe(250);
  });

  test("resolveMacIcon: custom icon beats the app icon", () => {
    const fork = buildResourceFork([
      { type: "icl8", id: CUSTOM_ICON_ID, bytes: icl8(255) }, // black custom
      { type: "icl8", id: 128, bytes: icl8(0) }, // white app icon
    ]);
    const custom = requireFixture(
      resolveMacIcon(fork, { hasCustomIcon: true, isApp: true }),
      "mac-icons.test.ts:153: expected resolveMacIcon(fork, { hasCustomIcon: true, isApp: true })",
    );
    expect(custom.rgba[0]).toBe(0); // black → the custom family won
    const app = requireFixture(
      resolveMacIcon(fork, { hasCustomIcon: false, isApp: true }),
      "mac-icons.test.ts:155: expected resolveMacIcon(fork, { hasCustomIcon: false, isApp: true })",
    );
    expect(app.rgba[0]).toBe(255); // white → the id-128 family
    expect(resolveMacIcon(fork, {})).toBeNull(); // plain doc: no raster
  });

  test("BNDL/FREF matches bundled non-APPL types like control panels (cdev) and extensions", () => {
    const fork = buildResourceFork([
      { type: "BNDL", id: 128, bytes: bndl() },
      { type: "FREF", id: 401, bytes: fref("cdev", 0) },
      { type: "icl8", id: 400, bytes: icl8(255) },
      { type: "icl8", id: 128, bytes: icl8(0) },
    ]);
    expect(appIconFamilyId(fork, "cdev")).toBe(400);
    const decoded = requireFixture(
      resolveMacIcon(fork, { hasBundle: true, macType: "cdev" }),
      "expected bundled cdev icon",
    );
    expect(decoded.rgba[0]).toBe(0);
  });

  test("Control Panel (cdev) falls back to standard -4064 icon id when no BNDL is present", () => {
    const fork = buildResourceFork([
      { type: "icl8", id: -4064, bytes: icl8(255) },
      { type: "icl8", id: 128, bytes: icl8(0) },
    ]);
    expect(appIconFamilyId(fork, "cdev")).toBe(-4064);
    const decoded = requireFixture(
      resolveMacIcon(fork, { macType: "cdev" }),
      "expected standard -4064 cdev icon",
    );
    expect(decoded.rgba[0]).toBe(0);
  });
});
