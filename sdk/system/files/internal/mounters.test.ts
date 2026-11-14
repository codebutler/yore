import { fixturePromise } from "../../../std/testing/promise.ts";
// Mounter catalog tests — the pure dispatch logic only. Paths that
// would lazy-import a mount service (mountEntry on a matching entry,
// ejectVolume) are exercised by the Playwright e2e instead; those
// services pull in the full VFS, which doesn't load headless.

import { describe, expect, test } from "bun:test";
import { listMounters, mountByType, mountEntry } from "./mounters.ts";

describe("mounter catalog", () => {
  test("lists only available mounters (no File System Access headless)", () => {
    const types = listMounters().map((m) => m.type);
    expect(types).toContain("iso");
    expect(types).not.toContain("host"); // no window/showDirectoryPicker in bun
    for (const m of listMounters()) {
      expect(typeof m.argForm).toBe("string");
      expect(typeof m.summary).toBe("string");
    }
  });

  test("mountByType returns undefined for unknown or unavailable types", async () => {
    expect(await mountByType("nope")).toBeUndefined();
    expect(await mountByType("host")).toBeUndefined(); // unavailable headless
    expect(await mountByType("iso")).toBeUndefined(); // not device-style
  });

  test("mountEntry rejects unclaimed entries, naming the supported forms", () => {
    return fixturePromise(() => {
      const entry = { type: "file", name: "notes.txt", path: "/Home/notes.txt" };
      expect(mountEntry(entry)).rejects.toThrow("not a mountable volume");
      expect(mountEntry(entry)).rejects.toThrow("<file.iso>");
      // Folders are never mountable, whatever the name.
      expect(mountEntry({ type: "folder", name: "x.iso", path: "/x.iso" })).rejects.toThrow(
        "not a mountable volume",
      );
    });
  });
});
