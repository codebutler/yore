// The standalone app's pointer cursor through its Skia library's own SDL
// (`ys_app_cursor`): the compiled app links SDL statically, so there is no
// SDL library to open. Needs YORE_SKIA_FFI_LIBRARY and YORE_SKIA_GPU_TESTS=1.
import { expect, test } from "bun:test";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import type { NativeCursor } from "../../sdk/platform/native/skia/objects.ts";
import { createAppCursor } from "../../sdk/platform/native/cursor/app.ts";
import { skiaCursorDecoder } from "../../sdk/platform/native/cursor/values.ts";
import { required } from "../../sdk/std/testing/required.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpuTest("the app's cursor is set through its own library, system and image alike", () => {
  const owner = createNativeSkia(required(library, "app-cursor-gpu: library"));
  try {
    const app = owner.createApp();
    try {
      app.createWindow({ width: 200, height: 150 });
      const shown: [NativeCursor, boolean][] = [];
      const setCursor = app.setCursor.bind(app);
      const cursor = createAppCursor(
        {
          setCursor(value) {
            const result = setCursor(value);
            shown.push([value, result]);
            return result;
          },
        },
        skiaCursorDecoder(owner.kit),
      );
      // The I-beam over a field: SDL's text cursor, shown by SDL.
      cursor.apply("text");
      expect(shown.at(-1)).toEqual([{ type: "system", id: 1 }, true]);
      // A repeat costs nothing.
      cursor.apply("text");
      expect(shown).toHaveLength(1);
      // An image cursor (Yore's own artwork is one): a 16 x 16 PNG.
      const surface = required(owner.kit.MakeSurface(16, 16), "surface");
      surface.getCanvas().clear(owner.kit.Color(255, 0, 0));
      const image = surface.makeImageSnapshot();
      const png = required(image.encodeToBytes(), "png");
      image.delete();
      surface.dispose();
      const url = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
      cursor.apply({ image: url, hotspot: [3, 4], fallback: "pointer" });
      const [imageCursor, imageShown] = required(shown.at(-1), "image cursor");
      expect(imageShown).toBe(true);
      expect(imageCursor).toMatchObject({ type: "image", width: 16, height: 16, hotX: 3, hotY: 4 });
      // Hidden, then the arrow back.
      cursor.apply("none");
      expect(shown.at(-1)).toEqual([{ type: "hidden" }, true]);
      cursor.apply(null);
      expect(shown.at(-1)).toEqual([{ type: "system", id: 0 }, true]);
      // A bad image is refused by the library, not shown.
      expect(() =>
        app.setCursor({
          type: "image",
          rgba: new Uint8Array(3),
          width: 1,
          height: 1,
          hotX: 0,
          hotY: 0,
        }),
      ).toThrow("cursor pixels do not match its size");
    } finally {
      app.dispose();
    }
  } finally {
    owner.dispose();
  }
});
