import { required as requireFixture } from "../../../../../std/testing/required.ts";
import { describe, test, expect } from "bun:test";
import {
  encodeFInfo,
  decodeFInfo,
  sidecarPathsFor,
  sidecarOwnerOf,
  FINFO_SIZE,
} from "./basilisk-sidecars.ts";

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
      requireFixture(
        decodeFInfo(bytes),
        "basilisk-sidecars.test.ts:24: expected decodeFInfo(bytes)",
      ).macType,
    ).toBe("PRE ");
    expect(decodeFInfo(new Uint8Array(4))).toBeNull();
    expect(decodeFInfo(null)).toBeNull();
  });
});

describe("sidecar paths", () => {
  test("maps into dotted helper dirs beside the file", () => {
    expect(sidecarPathsFor("Lemmings")).toEqual({
      rsrc: ".rsrc/Lemmings",
      finf: ".finf/Lemmings",
    });
    expect(sidecarPathsFor("Games/Lemmings")).toEqual({
      rsrc: "Games/.rsrc/Lemmings",
      finf: "Games/.finf/Lemmings",
    });
  });
  test("inverse identifies owner + kind, only for direct parents", () => {
    expect(sidecarOwnerOf("Games/.rsrc/Lemmings")).toEqual({
      owner: "Games/Lemmings",
      kind: "rsrc",
    });
    expect(sidecarOwnerOf(".finf/Lemmings")).toEqual({ owner: "Lemmings", kind: "finf" });
    expect(sidecarOwnerOf("Games/Lemmings")).toBeNull();
    expect(sidecarOwnerOf(".rsrc/Deep/Nested")).toBeNull(); // not a direct child
    expect(sidecarOwnerOf("Games/.rsrc")).toEqual({ kind: "dir" });
  });
});
