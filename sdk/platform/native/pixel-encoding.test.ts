import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { bindPixelEncodingHost, encodePixels } from "../pixel-encoding.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import { createNativeSkia } from "./skia/ffi.ts";
import { createNativePixelEncoding } from "./pixel-encoding.ts";

const pixels = {
  width: 2,
  height: 1,
  data: new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]),
};

async function checkEncoder(kit: SkiaApi, supportsJpeg: boolean): Promise<void> {
  const release = bindPixelEncodingHost(createNativePixelEncoding(kit));
  try {
    const png = await encodePixels(pixels, { type: "image/png" });
    expect(png.type).toBe("image/png");
    const image = kit.MakeImageFromEncoded(new Uint8Array(await png.arrayBuffer()));
    expect(image).not.toBeNull();
    const decoded = kit.MakeSurface(2, 1)!;
    try {
      expect([image!.width(), image!.height()]).toEqual([2, 1]);
      decoded.getCanvas().drawImage(image!, 0, 0);
      expect(
        Array.from(
          decoded.getCanvas().readPixels(0, 0, {
            width: 2,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          })!,
        ),
      ).toEqual(Array.from(pixels.data));
    } finally {
      decoded.dispose();
      image?.delete();
    }

    if (supportsJpeg) {
      const jpegPixels = {
        width: 16,
        height: 16,
        data: new Uint8ClampedArray(Array.from({ length: 16 * 16 }, () => [255, 0, 0, 255]).flat()),
      };
      const jpeg = await encodePixels(jpegPixels, { type: "image/jpeg", quality: 0.8 });
      expect(jpeg.type).toBe("image/jpeg");
      const jpegImage = kit.MakeImageFromEncoded(new Uint8Array(await jpeg.arrayBuffer()));
      expect(jpegImage).not.toBeNull();
      expect([jpegImage!.width(), jpegImage!.height()]).toEqual([16, 16]);
      jpegImage?.delete();
    }
    expect(Array.from(pixels.data)).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
    await expect(encodePixels(pixels, { type: "image/webp" })).rejects.toThrow("WebP");
  } finally {
    release();
  }
  await expect(encodePixels(pixels, { type: "image/png" })).rejects.toThrow("not bound");
}

test("portable pixel encoding contract produces decodable PNG with CanvasKit", async () => {
  const kit = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  await checkEncoder(kit, false);
});

const nativeLibrary = process.env.YORE_SKIA_FFI_LIBRARY;
(nativeLibrary ? test : test.skip)(
  "native image codec realizes the same encoding contract",
  async () => {
    const owner = createNativeSkia(nativeLibrary!);
    try {
      const baseline = owner.resources;
      await checkEncoder(owner.kit, true);
      expect(owner.resources).toBe(baseline);
    } finally {
      owner.dispose();
    }
  },
);
