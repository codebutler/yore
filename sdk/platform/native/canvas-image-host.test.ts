import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { bindCanvasImageHost, measureImage } from "../canvas.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import { createNativeCanvasImageHost } from "./canvas-image-host.ts";
import { createNativeSkia } from "./skia/ffi.ts";

async function checkImageDimensions(kit: SkiaApi, supportsSvg: boolean): Promise<void> {
  const surface = kit.MakeSurface(12, 7)!;
  let png: Uint8Array;
  try {
    surface.getCanvas().clear(kit.Color(40, 80, 120));
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      png = image.encodeToBytes(kit.ImageFormat.PNG)!;
    } finally {
      image.delete();
    }
  } finally {
    surface.dispose();
  }
  const dataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...png))}`;
  const release = bindCanvasImageHost(createNativeCanvasImageHost(kit));
  try {
    expect(await measureImage(dataUrl)).toEqual({ width: 12, height: 7 });
    expect(await measureImage(dataUrl.replace("image/png", "application/octet-stream"))).toEqual({
      width: 12,
      height: 7,
    });
    await expect(measureImage("data:image/png;base64,AAAA")).rejects.toThrow("decoder");
    await expect(measureImage("https://example.com/image.png")).rejects.toThrow("data URL");
    if (supportsSvg) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="9"/>';
      expect(await measureImage(`data:image/svg+xml,${encodeURIComponent(svg)}`)).toEqual({
        width: 13,
        height: 9,
      });
    }
  } finally {
    release();
  }
  await expect(measureImage(dataUrl)).rejects.toThrow("requires an image decoder");
}

test("CanvasKit host measures imported raster image data URLs", async () => {
  const kit = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  await checkImageDimensions(kit, false);
});

const nativeLibrary = process.env.YORE_SKIA_FFI_LIBRARY;
(nativeLibrary ? test : test.skip)(
  "native host measures raster and SVG image data URLs",
  async () => {
    const owner = createNativeSkia(nativeLibrary!);
    try {
      const baseline = owner.resources;
      await checkImageDimensions(owner.kit, true);
      expect(owner.resources).toBe(baseline);
    } finally {
      owner.dispose();
    }
  },
);
