import { expect, test } from "bun:test";
import { Glyph } from "./glyph.ts";

test("Glyph records a closed semantic icon specification", () => {
  const glyph = new Glyph(
    { base: "px-folder", inside: "px-terminal", overlay: "px-sync" },
    { box: 32, icon: 24, overlay: 10 },
  );

  expect(glyph.snapshot().state.content.glyph).toEqual({
    spec: { base: "px-folder", inside: "px-terminal", overlay: "px-sync" },
    metrics: { box: 32, icon: 24, overlay: 10 },
    isAlias: false,
    isShared: false,
    isSyncing: false,
  });
});

test("Glyph accepts renderer-owned raster image specifications", () => {
  expect(new Glyph({ fileImg: "blob:icon" }, { box: 16, icon: 16 }).snapshot()).toMatchObject({
    state: { content: { glyph: { spec: { fileImg: "blob:icon" } } } },
  });
});
