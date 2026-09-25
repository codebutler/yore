import { describe, expect, test } from "bun:test";
import { isUserReadOnly, isUserWritableEntry } from "./user-write-policy.ts";

describe("user-facing VFS write policy", () => {
  test("allows Library and every Library descendant", () => {
    expect(isUserReadOnly("/Home/Library")).toBe(false);
    expect(isUserReadOnly("/Home/Library/Linux/state-nommu.json")).toBe(false);
    expect(isUserReadOnly("/Home/Library/Discs/linux-nommu.iso")).toBe(false);
    expect(isUserReadOnly("/Home/Library/Wine/prefix.reg")).toBe(false);
  });

  test("continues to protect Trash", () => {
    expect(isUserReadOnly("/Home/Trash")).toBe(true);
    expect(isUserReadOnly("/Home/Trash/linux.iso")).toBe(true);
    expect(isUserReadOnly("/Home/Trashcan")).toBe(false);
  });

  test("does not restrict other Home paths", () => {
    expect(isUserReadOnly("/Home")).toBe(false);
    expect(isUserReadOnly("/Home/Documents/file.txt")).toBe(false);
  });

  test("allows any record type when its Home backend is writable", () => {
    for (const type of ["file", "music", "movie", "note", "folder", "unknown"]) {
      expect(
        isUserWritableEntry(
          { path: `/Home/Library/Discs/example-${type}`, type, writable: true },
          true,
        ),
      ).toBe(true);
    }
  });

  test("honors read-only entries, backends, and Trash policy", () => {
    expect(
      isUserWritableEntry(
        { path: "/Home/Library/Discs/linux.iso", type: "file", writable: false },
        true,
      ),
    ).toBe(false);
    expect(isUserWritableEntry({ path: "/System/kernel", type: "file" }, false)).toBe(false);
    expect(
      isUserWritableEntry({ path: "/Home/Trash/linux.iso", type: "file", writable: true }, true),
    ).toBe(false);
  });
});
