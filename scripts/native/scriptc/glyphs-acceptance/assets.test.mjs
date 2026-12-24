import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { inventoryAssets, repository } from "./assets.mjs";

test("the real Glyphs corpus has SVGs, metadata, attributions and valid bundled fonts", () => {
  const inventory = inventoryAssets();
  // A floor: icons are added all the time.
  expect(inventory.total).toBeGreaterThan(6000);
  expect(inventory.unmappedEmoji).toEqual([]);
  expect(inventory.sets).toHaveLength(10);
  expect(inventory.files.filter((file) => file.kind === "svg")).toHaveLength(inventory.total);
  expect(inventory.files.some((file) => file.path === "fonts/gf-22.woff2")).toBe(true);
  expect(inventory.sha256).toMatch(/^[a-f0-9]{64}$/);
});

test("a missing real SVG is a failure even though the app loader degrades gracefully", () => {
  expect(() =>
    inventoryAssets(repository, (path) => {
      if (path.endsWith("/pixelarticons/a-arrow-down.svg")) throw new Error("ENOENT");
      return readFileSync(path);
    }),
  ).toThrow("Missing svg asset");
});

test("missing sidecars and corrupt fonts cannot be mistaken for successful acceptance", () => {
  for (const missing of ["manifest.json", "emoji-map.json", "attribution.json"]) {
    expect(() =>
      inventoryAssets(repository, (path) => {
        if (path.endsWith("/" + missing)) throw new Error("ENOENT");
        return readFileSync(path);
      }),
    ).toThrow("Invalid required metadata");
  }
  expect(() =>
    inventoryAssets(repository, (path) => {
      if (path.endsWith("/gf-22.woff2")) return Buffer.from("bad font");
      return readFileSync(path);
    }),
  ).toThrow("Invalid font asset");
});

test("a changed SVG changes corpus provenance", () => {
  const original = inventoryAssets();
  const changed = inventoryAssets(repository, (path) => {
    const bytes = readFileSync(path);
    return path.endsWith("/pixelarticons/a-arrow-down.svg")
      ? Buffer.concat([bytes, Buffer.from("\n<!-- changed -->\n")])
      : bytes;
  });
  expect(changed.sha256).not.toBe(original.sha256);
});
