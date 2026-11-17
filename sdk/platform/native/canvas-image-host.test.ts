import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { bindCanvasImageHost, measureImage } from "../canvas.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import { createNativeCanvasImageHost } from "./canvas-image-host.ts";
import { createNativeSkia } from "./skia/ffi.ts";

async function checkImageDimensions(kit: SkiaApi, supportsSvg: boolean): Promise<void> {
  const surface = requireFixture(
    kit.MakeSurface(12, 7),
    "canvas-image-host.test.ts:10: expected kit.MakeSurface(12, 7)",
  );
  let png: Uint8Array;
  try {
    surface.getCanvas().clear(kit.Color(40, 80, 120));
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      png = requireFixture(
        image.encodeToBytes(kit.ImageFormat.PNG),
        "canvas-image-host.test.ts:17: expected image.encodeToBytes(kit.ImageFormat.PNG)",
      );
    } finally {
      image.delete();
    }
  } finally {
    surface.dispose();
  }
  const dataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...png))}`;
  const requests: string[] = [];
  const request: typeof fetch = (input) => {
    return fixturePromise(() => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requests.push(url);
      if (url.endsWith("/missing.png")) return new Response(null, { status: 404 });
      if (url.endsWith("/image.svg"))
        return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="13" height="9"/>', {
          headers: { "content-type": "image/svg+xml; charset=utf-8" },
        });
      return new Response(png, { headers: { "content-type": "image/png" } });
    });
  };
  const release = bindCanvasImageHost(createNativeCanvasImageHost(kit, request));
  try {
    expect(await measureImage(dataUrl)).toEqual({ width: 12, height: 7 });
    expect(await measureImage(dataUrl.replace("image/png", "application/octet-stream"))).toEqual({
      width: 12,
      height: 7,
    });
    {
      expect(measureImage("data:image/png;base64,AAAA")).rejects.toThrow("decoder");
      await Promise.resolve();
    }
    expect(await measureImage("https://example.com/image.png")).toEqual({ width: 12, height: 7 });
    {
      expect(measureImage("https://example.com/missing.png")).rejects.toThrow("HTTP 404");
      await Promise.resolve();
    }
    {
      expect(measureImage("file:///image.png")).rejects.toThrow("HTTP(S) URL");
      await Promise.resolve();
    }
    {
      expect(measureImage("relative/image.png")).rejects.toThrow("absolute HTTP(S) URL");
      await Promise.resolve();
    }
    expect(requests).toEqual(["https://example.com/image.png", "https://example.com/missing.png"]);
    if (supportsSvg) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="9"/>';
      expect(await measureImage(`data:image/svg+xml,${encodeURIComponent(svg)}`)).toEqual({
        width: 13,
        height: 9,
      });
      expect(await measureImage("https://example.com/image.svg")).toEqual({
        width: 13,
        height: 9,
      });
    }
  } finally {
    release();
  }
  {
    expect(measureImage(dataUrl)).rejects.toThrow("requires an image decoder");
    await Promise.resolve();
  }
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
    const owner = createNativeSkia(
      requireFixture(nativeLibrary, "canvas-image-host.test.ts:78: expected nativeLibrary"),
    );
    try {
      const baseline = owner.resources;
      await checkImageDimensions(owner.kit, true);
      expect(owner.resources).toBe(baseline);
    } finally {
      owner.dispose();
    }
  },
);
