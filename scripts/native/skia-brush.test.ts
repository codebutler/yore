import { required } from "../../sdk/std/testing/required.ts";
import { Canvas } from "../../sdk/gui/toolkit.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { canvasDrawing, claimCanvasDrawing } from "../../sdk/gui/canvas-surface.ts";
import { executeCanvasDrawing } from "../../sdk/platform/renderer/canvas-drawing.ts";
import { expect, test } from "bun:test";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import {
  applyStroke,
  fillBrushSurface,
  readBrushPixels,
  writeBrushPixels,
  encodeBrushSurface,
  decodeBrushImage,
} from "../../apps/brush/strokes.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;
nativeTest(
  "native binding preserves actual Brush byte restore, fill, snapshot and PNG calls",
  () => {
    const owner = createNativeSkia(required(library, "scripts/native/skia-brush.test.ts:22"));
    const kit = owner.kit;
    const surface = required(kit.MakeSurface(3, 2), "scripts/native/skia-brush.test.ts:24");
    const canvas = claimCanvasDrawing(new Canvas().backing(3, 2));
    const renderer = new RecordingRenderer();
    renderer.command = (_tree, command) => {
      if (command.type !== "canvas-surface") throw new Error("Unexpected command");
      return executeCanvasDrawing(kit, surface, command.action, () => {
        surface.flush();
      });
    };
    canvas.mount(renderer, "native-brush");
    const target = canvasDrawing(canvas);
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
      applyStroke({ tool: "fill", color: "#ff0000", size: 1, point: { x: 0, y: 0 } }, target);
      expect(readBrushPixels(target).data.slice(0, 4)).toEqual(
        Uint8ClampedArray.of(255, 0, 0, 255),
      );
      writeBrushPixels(target, { width: 3, height: 2, data: bytes });
      expect(readBrushPixels(target).data).toEqual(bytes);
      fillBrushSurface(target, "#0c2238");
      applyStroke(
        { tool: "line", color: "#ff0000", size: 1, start: { x: 0, y: 0 }, end: { x: 2, y: 1 } },
        target,
      );
      const painterPng = target.encodePng();
      surface.getCanvas().clear(kit.Color(12, 34, 56));
      const pen = new kit.Paint();
      try {
        pen.setAntiAlias(false);
        pen.setColor(kit.Color(255, 0, 0));
        pen.setStyle(kit.PaintStyle.Stroke);
        pen.setStrokeWidth(1);
        pen.setStrokeCap(kit.StrokeCap.Square);
        pen.setStrokeJoin(kit.StrokeJoin.Miter);
        surface.getCanvas().drawLine(0, 0, 2, 1, pen);
      } finally {
        pen.delete();
      }
      expect(target.encodePng()).toEqual(painterPng);
      fillBrushSurface(target, "#0c2238");
      const encoded = encodeBrushSurface(target);
      const image = decodeBrushImage(target, encoded);
      surface.getCanvas().clear(kit.WHITE);
      target.paint((p) => {
        p.drawImage(image, 0, 0);
      });
      expect(readBrushPixels(target).data.slice(0, 4)).toEqual(
        Uint8ClampedArray.of(12, 34, 56, 255),
      );
    } finally {
      canvas.dispose();
      surface.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);
