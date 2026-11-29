import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createNativeSkia } from "../skia/ffi.ts";
import { CURSOR_SET } from "../../renderer/cursor-set.js";
import { loadNativeCursorArtwork, nativeCursorArtwork } from "./artwork.ts";

test("native cursor lookup selects each named shape and theme variant", () => {
  const light = { image: "light", hotspot: [4, 3] as const, fallback: "default" as const };
  const dark = { image: "dark", hotspot: [4, 3] as const, fallback: "default" as const };
  const artwork = new Map([
    ["default:light", light],
    ["default:dark", dark],
  ]);
  expect(nativeCursorArtwork(artwork, "default", "light")).toBe(light);
  expect(nativeCursorArtwork(artwork, "default", "dark")).toBe(dark);
  expect(nativeCursorArtwork(artwork, "none", "light")).toBeNull();
});

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;
nativeTest("native Skia rasterizes every shared cursor SVG into an SDL-ready PNG", async () => {
  const native = createNativeSkia(requireFixture(library, "artwork.test.ts:23: expected library"));
  try {
    const artwork = await loadNativeCursorArtwork(native.kit, (file) =>
      readFile(
        fileURLToPath(
          new URL(`../../../../img/cursors/pixelarticons/svg-cursor/${file}`, import.meta.url),
        ),
      ),
    );
    expect(artwork.size).toBe(Object.keys(CURSOR_SET).length * 2);
    for (const [name, entry] of Object.entries(CURSOR_SET)) {
      const light = requireFixture(
        nativeCursorArtwork(artwork, name, "light"),
        'artwork.test.ts:34: expected nativeCursorArtwork(artwork, name, "light")',
      );
      const dark = requireFixture(
        nativeCursorArtwork(artwork, name, "dark"),
        'artwork.test.ts:35: expected nativeCursorArtwork(artwork, name, "dark")',
      );
      expect(light.hotspot).toEqual(entry.hotspot);
      expect(dark.image === light.image).toBe(!entry.dark);
      const encoded = Uint8Array.from(atob(light.image.split(",")[1]), (c) => c.charCodeAt(0));
      const image = native.kit.MakeImageFromEncoded(encoded);
      expect(image).not.toBeNull();
      expect(requireFixture(image, "artwork.test.ts:41: expected image").width()).toBeGreaterThan(
        0,
      );
      expect(requireFixture(image, "artwork.test.ts:42: expected image").height()).toBeGreaterThan(
        0,
      );
      requireFixture(image, "artwork.test.ts:43: expected image").delete();
    }
    expect(native.resources).toBe(0);
  } finally {
    native.dispose();
  }
});
