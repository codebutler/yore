import { expect, test } from "bun:test";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import {
  readBrushPixels,
  writeBrushPixels,
  floodBrushSurface,
  encodeBrushSurface,
  decodeBrushImage,
} from "../../apps/brush/strokes.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;
nativeTest(
  "native binding preserves actual Brush byte restore, fill, snapshot and PNG calls",
  () => {
    const owner = createNativeSkia(library!);
    const kit = owner.kit;
    const surface = kit.MakeSurface(3, 2)!;
    const target = {
      type: "canvaskit-surface" as const,
      kit,
      surface,
      current: () => true,
      present: () => surface.flush(),
    };
    try {
      const bytes = Uint8ClampedArray.from([
        123, 57, 201, 0, 12, 243, 88, 128, 254, 1, 125, 255, 17, 93, 200, 1, 35, 99, 72, 127, 0, 0,
        0, 0,
      ]);
      writeBrushPixels(target, { width: 3, height: 2, data: bytes });
      expect(readBrushPixels(target).data).toEqual(bytes);
      const padded = new Uint8Array(40);
      padded.set(bytes, 5);
      expect(surface.getCanvas().writePixels(padded.subarray(5, 29), 3, 2, 0, 0)).toBe(true);
      expect(readBrushPixels(target).data).toEqual(bytes);
      floodBrushSurface(target, 0, 0, "#ff0000");
      expect(readBrushPixels(target).data.slice(0, 4)).toEqual(
        Uint8ClampedArray.of(255, 0, 0, 255),
      );
      writeBrushPixels(target, { width: 3, height: 2, data: bytes });
      expect(readBrushPixels(target).data).toEqual(bytes);
      surface.getCanvas().clear(kit.Color(12, 34, 56));
      const encoded = encodeBrushSurface(target);
      const image = decodeBrushImage(kit, encoded);
      surface.getCanvas().clear(kit.WHITE);
      surface.getCanvas().drawImage(image, 0, 0);
      expect(readBrushPixels(target).data.slice(0, 4)).toEqual(
        Uint8ClampedArray.of(12, 34, 56, 255),
      );
      image.delete();
    } finally {
      surface.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);
