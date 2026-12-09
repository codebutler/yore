import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assetNames,
  parseManifest,
  publishVersion,
  standardPointer,
  uploadPlan,
  verifyStaged,
} from "./publish-staged.mjs";

const sha = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");

function provided(overrides = {}) {
  return {
    pointer: "provided",
    version: "1",
    pointerAsset: "latest.json",
    files: [
      {
        name: "root.pieces",
        key: "root.pieces",
        bytes: 5,
        sha256: sha("piece"),
        contentType: "application/octet-stream",
      },
      {
        name: "seed.json",
        key: "seed.json",
        bytes: 2,
        sha256: sha("{}"),
        contentType: "application/json",
      },
    ],
    ...overrides,
  };
}

function standard() {
  return {
    pointer: "standard",
    files: [
      {
        name: "disc.img",
        key: "disc.img",
        bytes: 5,
        sha256: sha("piece"),
        contentType: "application/octet-stream",
        image: true,
      },
    ],
  };
}

describe("parseManifest", () => {
  test("accepts a provided pointer and lists its assets, pointer last", () => {
    const m = parseManifest(provided(), "champagne-root");
    expect(assetNames(m)).toEqual(["root.pieces", "seed.json", "latest.json"]);
  });

  test("rejects keys that escape the version folder", () => {
    for (const key of ["../x", "a/../b", "/abs", "a//b", "..", "latest.json", "a b"]) {
      const m = provided();
      m.files[0].key = key;
      expect(() => parseManifest(m, "champagne-root")).toThrow();
    }
  });

  test("rejects shell-unsafe names, content types and versions", () => {
    const badName = provided();
    badName.files[0].name = "x;rm -rf";
    expect(() => parseManifest(badName, "p")).toThrow(/bad name/);
    const badType = provided();
    badType.files[0].contentType = "text/plain\nX: y";
    expect(() => parseManifest(badType, "p")).toThrow(/contentType/);
    expect(() => parseManifest(provided({ version: "1/2" }), "p")).toThrow(/version/);
  });

  test("rejects files over GitHub's 2 GiB asset limit", () => {
    const m = provided();
    m.files[0].bytes = 2 ** 31;
    expect(() => parseManifest(m, "p")).toThrow(/2 GiB/);
  });

  test("rejects duplicate names and keys", () => {
    const m = provided();
    m.files[1].name = "root.pieces";
    expect(() => parseManifest(m, "p")).toThrow(/twice/);
    const k = provided();
    k.files[1].key = "root.pieces";
    expect(() => parseManifest(k, "p")).toThrow(/share/);
  });

  test("a standard pointer needs one image and no version", () => {
    expect(parseManifest(standard(), "p").pointer).toBe("standard");
    const noImage = standard();
    noImage.files[0].image = false;
    expect(() => parseManifest(noImage, "p")).toThrow(/image/);
    expect(() => parseManifest({ ...standard(), version: "3" }, "p")).toThrow(/next channel/);
  });
});

describe("verifyStaged", () => {
  const dir = mkdtempSync(join(tmpdir(), "publish-staged-"));
  writeFileSync(join(dir, "root.pieces"), "piece");
  writeFileSync(join(dir, "seed.json"), "{}");
  writeFileSync(join(dir, "latest.json"), JSON.stringify({ version: "1" }));

  test("passes matching files and a pointer of the manifest's version", () => {
    expect(verifyStaged(parseManifest(provided(), "p"), dir)).toHaveLength(3);
  });

  test("fails on a wrong sha256 or a pointer of another version", () => {
    const wrong = provided();
    wrong.files[1].sha256 = sha("other");
    expect(() => verifyStaged(parseManifest(wrong, "p"), dir)).toThrow(/sha256/);
    expect(() => verifyStaged(parseManifest(provided({ version: "2" }), "p"), dir)).toThrow(
      /version 1, manifest says 2/,
    );
  });
});

describe("versions and uploads", () => {
  test("a provided version must not already be live", () => {
    const m = parseManifest(provided(), "p");
    expect(publishVersion(m, null)).toBe("1");
    expect(publishVersion(m, { version: "0" })).toBe("1");
    expect(() => publishVersion(m, { version: "1" })).toThrow(/already live/);
    expect(() => publishVersion(m, { version: "2" })).toThrow(/older than the live 2/);
    expect(() => publishVersion(m, { version: 3 })).toThrow(/older/);
    expect(publishVersion(m, { version: "3287d779063081d0" })).toBe("1");
  });

  test("a standard pointer takes the live version + 1", () => {
    const m = parseManifest(standard(), "p");
    expect(publishVersion(m, null)).toBe("1");
    expect(publishVersion(m, { version: 4 })).toBe("5");
  });

  test("uploads every file under <pkg>/<version>/, the pointer last", () => {
    expect(uploadPlan(parseManifest(provided(), "champagne-root"), "champagne-root", "1")).toEqual([
      ["root.pieces", "champagne-root/1/root.pieces", "application/octet-stream"],
      ["seed.json", "champagne-root/1/seed.json", "application/json"],
      ["latest.json", "champagne-root/latest.json", "application/json"],
    ]);
  });

  test("writes the standard pointer for the image file", () => {
    expect(standardPointer(parseManifest(standard(), "p"), "p", "5", "https://h/packages")).toEqual(
      {
        version: 5,
        image: { url: "https://h/packages/p/5/disc.img", bytes: 5, sha256: sha("piece") },
      },
    );
  });
});
