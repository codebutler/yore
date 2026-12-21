import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  lagoonFolder,
  lagoonFolderInset,
  LAGOON_SHARED_BADGE,
  glyphBadge,
} from "./glyph-layout.ts";
import { lagoonIconAsset, lagoonTintMask } from "./icon-assets.ts";
import type { GlyphState } from "./types.ts";

const folder: GlyphState = {
  spec: { base: "px-folder", inside: "px-users" },
  metrics: { icon: 18, box: 18, inside: 18 },
  isShared: true,
  isSyncing: false,
  isAlias: false,
};
const bounds = { left: 0, top: 0, width: 18, height: 18, right: 18, bottom: 18 };

test("Lagoon combines the folder artwork but keeps corner badges independent", () => {
  expect(lagoonFolder(folder)).toEqual({
    asset: "img/icons/yore/lagoon-folder-users.svg",
    integrated: true,
  });
  expect(glyphBadge(folder, bounds)?.kind).toBe("shared");
  expect(glyphBadge({ ...folder, isAlias: true }, bounds)?.kind).toBe("alias");
  expect(
    lagoonFolder({ ...folder, spec: { base: "px-folder", overlay: "px-lock" } }),
  ).toBeUndefined();
  expect(
    lagoonFolder({ ...folder, spec: { base: "px-file", inside: "px-users" } }),
  ).toBeUndefined();
});

test("custom folder symbols still fit the front even when list rows request a full-size icon", () => {
  expect(lagoonFolder({ ...folder, spec: { base: "px-folder", inside: "px-custom" } })).toEqual({
    asset: "img/icons/yore/lagoon-folder-plain.svg",
    integrated: false,
  });
  const inset = lagoonFolderInset(18, bounds);
  expect(inset.width).toBeLessThan(9);
  expect(inset.bottom).toBeLessThan(18);
  expect((inset.left + inset.right) / 2).toBe(9);
});

test("Home folder emblems, share badge and status masks have local SVG artwork", () => {
  const assets = [
    LAGOON_SHARED_BADGE,
    lagoonIconAsset("share"),
    lagoonIconAsset("modem"),
    lagoonTintMask("px-modem"),
    lagoonTintMask("share"),
  ];
  for (const key of [
    "grid-2x2",
    "file-text",
    "gamepad",
    "library",
    "video",
    "music",
    "users",
    "globe",
    "sync",
  ]) {
    const art = lagoonFolder({ ...folder, spec: { base: "px-folder", inside: `px-${key}` } });
    expect(art?.integrated).toBe(true);
    assets.push(art?.asset);
  }
  for (const asset of assets) {
    if (!asset) throw new Error("Missing Lagoon artwork");
    expect(readFileSync(new URL(`../../../${asset}`, import.meta.url), "utf8")).toContain("<svg");
  }
});
