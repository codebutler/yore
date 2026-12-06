import { describe, expect, test } from "bun:test";
import { required as requireFixture } from "../../std/testing/required.ts";
import {
  FINDER_INFO_XATTR,
  FINFO_SIZE,
  RESOURCE_FORK_XATTR,
  decodeFInfo,
  encodeFInfo,
  finderInfoFields,
  finderInfoOf,
  forkXattr,
  xattrFork,
  xattrNames,
} from "./mac.ts";

describe("FInfo", () => {
  test("round-trips type/creator/flags in 16 big-endian bytes", () => {
    const bytes = encodeFInfo({ macType: "APPL", macCreator: "Psyg", finderFlags: 0x4400 });
    expect(bytes.length).toBe(FINFO_SIZE);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("APPL");
    expect([bytes[8], bytes[9]]).toEqual([0x44, 0x00]);
    expect(decodeFInfo(bytes)).toEqual({
      macType: "APPL",
      macCreator: "Psyg",
      finderFlags: 0x4400,
    });
  });
  test("short codes pad with spaces; short bytes decode null", () => {
    const bytes = encodeFInfo({ macType: "PRE", macCreator: "", finderFlags: 0 });
    expect(
      requireFixture(decodeFInfo(bytes), "mac.test.ts: expected decodeFInfo(bytes)").macType,
    ).toBe("PRE ");
    expect(decodeFInfo(new Uint8Array(4))).toBeNull();
    expect(decodeFInfo(null)).toBeNull();
  });
});

describe("extended attributes on a record", () => {
  test("each attribute has a fork, and back", () => {
    expect(xattrFork(RESOURCE_FORK_XATTR)).toBe("rsrc");
    expect(xattrFork("com.apple.TextEncoding")).toBe("xattr:com.apple.TextEncoding");
    expect(forkXattr("rsrc")).toBe(RESOURCE_FORK_XATTR);
    expect(forkXattr("xattr:com.apple.TextEncoding")).toBe("com.apple.TextEncoding");
    expect(forkXattr("thumbnail")).toBeNull();
  });

  test("FinderInfo keeps the Mac's other bytes; the fields win for type, creator, flags", async () => {
    const stored = new Uint8Array(32);
    stored.set(encodeFInfo({ macType: "TEXT", macCreator: "ttxt", finderFlags: 0 }));
    stored[10] = 0x12; // location, set by the Mac
    stored[31] = 0x7f; // an FXInfo byte
    // Filer then changed the type.
    const rec = {
      macType: "RTF ",
      macCreator: "ttxt",
      finderFlags: 0x0100,
      forks: { [xattrFork(FINDER_INFO_XATTR)]: new Blob([stored]) },
    };
    const info = requireFixture(await finderInfoOf(rec), "mac.test.ts: expected FinderInfo");
    expect(info.length).toBe(32);
    expect(decodeFInfo(info)).toEqual({ macType: "RTF ", macCreator: "ttxt", finderFlags: 0x0100 });
    expect(info[10]).toBe(0x12);
    expect(info[31]).toBe(0x7f);
  });

  test("a record with no Mac fields and nothing stored has no FinderInfo", async () => {
    expect(await finderInfoOf({})).toBeNull();
    expect(xattrNames({})).toEqual([]);
  });

  test("empty type and creator clear the fields", () => {
    expect(finderInfoFields(new Uint8Array(32))).toEqual({
      macType: undefined,
      macCreator: undefined,
      finderFlags: undefined,
    });
    const bytes = new Uint8Array(32);
    bytes.set(encodeFInfo({ macType: "APPL", macCreator: "ttxt", finderFlags: 0x2000 }));
    expect(finderInfoFields(bytes)).toEqual({
      macType: "APPL",
      macCreator: "ttxt",
      finderFlags: 0x2000,
    });
  });

  test("the names a Mac lists: FinderInfo, a non-empty resource fork, the rest", () => {
    const rec = {
      macType: "TEXT",
      macCreator: "ttxt",
      forks: {
        rsrc: new Blob([]),
        "xattr:com.apple.TextEncoding": new Blob(["macintosh;0"]),
        thumbnail: new Blob(["png"]),
      },
    };
    expect(xattrNames(rec)).toEqual([FINDER_INFO_XATTR, "com.apple.TextEncoding"]);
    expect(xattrNames({ forks: { rsrc: new Blob(["x"]) } })).toEqual([RESOURCE_FORK_XATTR]);
  });
});
