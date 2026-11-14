import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { bindImageScalingHost, sampleImage, scaleImage } from "../blob.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import { createNativeSkia } from "./skia/ffi.ts";
import { createNativeImageScaling } from "./image-scaling.ts";

async function checkScaling(kit: SkiaApi, supportsJpeg: boolean): Promise<void> {
  const source = requireFixture(
    kit.MakeSurface(8, 4),
    "image-scaling.test.ts:10: expected kit.MakeSurface(8, 4)",
  );
  let png: Uint8Array;
  try {
    source.getCanvas().clear(kit.Color(255, 0, 0));
    source.flush();
    const image = source.makeImageSnapshot();
    try {
      png = requireFixture(
        image.encodeToBytes(kit.ImageFormat.PNG),
        "image-scaling.test.ts:17: expected image.encodeToBytes(kit.ImageFormat.PNG)",
      );
    } finally {
      image.delete();
    }
  } finally {
    source.dispose();
  }
  const input = new Blob([new Uint8Array(png)], { type: "image/png" });
  const release = bindImageScalingHost(createNativeImageScaling(kit));
  try {
    const sample = await sampleImage(input, 4);
    expect([sample.width, sample.height]).toEqual([4, 2]);
    expect(Array.from(sample.data.slice(0, 4))).toEqual([255, 0, 0, 255]);
    const scaled = await scaleImage(input, { maxDim: 4, type: "image/png" });
    expect([scaled.width, scaled.height, scaled.blob.type]).toEqual([4, 2, "image/png"]);
    const decoded = kit.MakeImageFromEncoded(new Uint8Array(await scaled.blob.arrayBuffer()));
    expect(decoded).not.toBeNull();
    expect([
      requireFixture(decoded, "image-scaling.test.ts:34: expected decoded").width(),
      requireFixture(decoded, "image-scaling.test.ts:34: expected decoded").height(),
    ]).toEqual([4, 2]);
    decoded?.delete();

    const unchanged = await scaleImage(input, { maxDim: 16, type: "image/png" });
    expect([unchanged.width, unchanged.height]).toEqual([8, 4]);
    {
      expect(scaleImage(new Blob(["not an image"]), { maxDim: 4 })).rejects.toThrow("decode");
      await Promise.resolve();
    }
    {
      expect(scaleImage(input, { maxDim: 4, type: "image/webp" })).rejects.toThrow("image/webp");
      await Promise.resolve();
    }

    if (supportsJpeg) {
      const jpeg = await scaleImage(input, { maxDim: 4, quality: 0.85 });
      expect([jpeg.width, jpeg.height, jpeg.blob.type]).toEqual([4, 2, "image/jpeg"]);
      const decodedJpeg = kit.MakeImageFromEncoded(new Uint8Array(await jpeg.blob.arrayBuffer()));
      expect(decodedJpeg).not.toBeNull();
      decodedJpeg?.delete();
    }
  } finally {
    release();
  }
  {
    expect(scaleImage(input, { maxDim: 4 })).rejects.toThrow("not bound");
    await Promise.resolve();
  }
  {
    expect(sampleImage(input, 4)).rejects.toThrow("not bound");
    await Promise.resolve();
  }
}

test("Skia image scaling bounds dimensions without upscaling and returns a decodable image", async () => {
  const kit = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  await checkScaling(kit, false);
});

const nativeLibrary = process.env.YORE_SKIA_FFI_LIBRARY;
(nativeLibrary ? test : test.skip)("native image scaling also encodes Chirp's JPEG", async () => {
  const owner = createNativeSkia(
    requireFixture(nativeLibrary, "image-scaling.test.ts:68: expected nativeLibrary"),
  );
  try {
    const baseline = owner.resources;
    await checkScaling(owner.kit, true);
    expect(owner.resources).toBe(baseline);
  } finally {
    owner.dispose();
  }
});
