import { required as requireFixture } from "../../std/testing/required.ts";
// A dragged window reuses its raster (GPU-drag-idle Task 2,
// docs/perf/2026-11-skia-output-damage.md "Drag diagnosis").
//
// The paint trace showed the dragged Filer window re-recording, then painting
// `direct:misses`, on most drag frames. Its positions came from the elastic
// grid snap, whose quadratic offset leaves the window 0.2, 0.8, 1.8 or 3.2
// CSS px off the cell even for whole-pixel pointer deltas; a fractional
// pointer delta does the same with snap off. Each step changed the raster's
// device-pixel phase, so the raster could not be reused without resampling.
// The window system now places a dragged window on the device-pixel grid,
// and the raster cache matches a phase, not a floating-point origin.

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaPointerSample, type SkiaTree } from "./skia-renderer.ts";
import {
  paintTraceEnabled,
  setPaintTraceEnabled,
  type PaintTraceFrame,
} from "./skia-paint-trace.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

interface PaintTraceGlobal {
  frames(): PaintTraceFrame[];
  reset(): void;
}
const trace = () =>
  requireFixture(
    (globalThis as { yoreSkiaPaint?: PaintTraceGlobal }).yoreSkiaPaint,
    "skia-window-drag-raster.test.ts:42: expected (globalThis as { yoreSkiaPaint?: PaintTraceGlobal }).yoreSkiaPaint",
  );

afterEach(() => {
  if (paintTraceEnabled()) trace().reset();
  setPaintTraceEnabled(false);
});

const VIEW = { width: 320, height: 240 };

function fixture(scale: number) {
  const width = Math.ceil(VIEW.width * scale),
    height = Math.ceil(VIEW.height * scale);
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-window-drag-raster.test.ts:54: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const swatch = new Box()
    .w(60)
    .h(24)
    .flexNone()
    .background(Color.rgb(20, 120, 200));
  const label = new Text("Moving window, antialiased text");
  const root = new Window({
    frame: { name: "Moving", noTitlebar: true, noResize: true, width: 200, height: 120 },
  }).child(new Box().child(label).child(swatch));
  const target = {
    kit,
    surface,
    text,
    scale,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: VIEW.width,
        viewportHeight: VIEW.height,
        containingWidth: VIEW.width,
        containingHeight: VIEW.height,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  root.setVisibility(true);
  root.reveal(false);
  root.setActive(true);
  const tree: SkiaTree = renderer.tree(windowSystem(root).frameId());
  const draw = () => {
    mounted.flush();
    tree.flush();
    trace().reset();
    renderer.drawSurface(target, [tree]);
    const own = requireFixture(
      trace().frames().at(-1),
      "skia-window-drag-raster.test.ts:96: expected trace() .frames() .at(-1)",
    ).paints.find((paint) => paint.root === tree.scene.rootId);
    return own ? own.outcome : "none";
  };
  const pixels = () =>
    requireFixture(
      surface.getCanvas().readPixels(0, 0, {
        width,
        height,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-window-drag-raster.test.ts:103: expected surface.getCanvas().readPixels(0, 0, { width, height, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpac",
    );
  /** The frame painted with no raster: the painter straight onto the surface. */
  const direct = () => {
    // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
    // oxlint-disable-next-line typescript/unbound-method
    const method = tree.blit;
    tree.blit = (canvas) => {
      tree.painter.paint(
        canvas,
        tree.scene,
        tree.layout,
        tree.pendingSliderProjections,
        tree.progressStarts,
      );
    };
    try {
      mounted.flush();
      tree.flush();
      renderer.drawSurface(target, [tree]);
      return pixels();
    } finally {
      tree.blit = method;
    }
  };
  /** The frame from a raster recorded at the current position. */
  const fresh = () => {
    tree.releasePicture();
    draw();
    return pixels();
  };
  const pointer = (sample: Partial<SkiaPointerSample>) =>
    renderer.pointer(tree, {
      type: "move",
      pointerId: 1,
      x: 0,
      y: 0,
      button: 0,
      buttons: 1,
      pointerType: "mouse",
      primary: true,
      ...sample,
    });
  return {
    root,
    tree,
    swatch,
    draw,
    pixels,
    direct,
    fresh,
    pointer,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

/** The retained extent index a damage repaint walks is snapshotted on a
 *  timer after each record; wait past it. */
const snapshotted = () => new Promise((resolve) => setTimeout(resolve, 10));

const maxDifference = (a: Uint8Array, b: Uint8Array) => {
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
  return max;
};
const differing = (a: Uint8Array, b: Uint8Array) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
};

test("moving a window by whole device pixels reuses its raster", () => {
  setPaintTraceEnabled(true);
  for (const scale of [1, 1.25, 1.5, 2])
    for (const start of [10, 17.3, 40 / 3]) {
      const f = fixture(scale);
      try {
        f.root.setGeometry({ left: start, top: start });
        f.draw();
        expect(f.draw()).toBe("reused");
        const seen: string[] = [];
        for (let step = 1; step <= 16; step++) {
          // Whole device pixels, in both directions, from a fractional start.
          const pixelsMoved = step % 3 === 0 ? -step : step;
          f.root.setGeometry({
            left: start + pixelsMoved / scale,
            top: start + (2 * step) / scale,
          });
          seen.push(f.draw());
        }
        expect({ scale, start, seen }).toEqual({
          scale,
          start,
          seen: Array.from({ length: 16 }, () => "reused"),
        });
        // The reused raster, moved, is the raster recorded where it now is.
        const moved = f.pixels();
        expect(differing(moved, f.fresh())).toBe(0);
      } finally {
        f.dispose();
      }
    }
});

test("a window moved while its content changes repaints only the content damage", async () => {
  setPaintTraceEnabled(true);
  for (const scale of [1, 1.5, 2]) {
    const f = fixture(scale);
    try {
      f.root.setGeometry({ left: 20.4, top: 20 });
      f.draw();
      // The retained extent index a damage repaint walks follows the record.
      await snapshotted();
      expect(f.draw()).toBe("reused");
      const seen: string[] = [];
      for (let step = 1; step <= 6; step++) {
        f.root.setGeometry({ left: 20.4 + (3 * step) / scale, top: 20 + step / scale });
        f.swatch.background(Color.rgb(20 + step * 30, 120, 200));
        seen.push(f.draw());
        await snapshotted();
      }
      expect({ scale, seen }).toEqual({
        scale,
        seen: Array.from({ length: 6 }, () => "repainted"),
      });
      const repainted = f.pixels();
      expect(differing(repainted, f.fresh())).toBe(0);
    } finally {
      f.dispose();
    }
  }
});

test("drag at dpr 1.5 stays pixel-identical to direct painting", () => {
  setPaintTraceEnabled(true);
  for (const snap of [true, false]) {
    const f = fixture(1.5);
    try {
      f.root.setSnapToGrid(() => snap);
      f.root.setGeometry({ left: 30, top: 30 });
      f.draw();
      expect(f.draw()).toBe("reused");
      f.pointer({ type: "down", x: 60, y: 60 });
      // The press itself changes the window's layout inputs once.
      f.draw();
      const seen: string[] = [];
      for (let step = 1; step <= 24; step++) {
        // Fractional pointer deltas, as a trackpad sends.
        const x = 60 + step * 1.37,
          y = 60 + Math.sin(step) * 3.3 + step * 0.41;
        f.pointer({ type: "move", x, y });
        seen.push(f.draw());
        const frame = f.root.frame();
        // Device-pixel aligned: the raster is never resampled between pixels.
        expect(Math.abs(frame.left * 1.5 - Math.round(frame.left * 1.5))).toBeLessThan(1e-9);
        expect(Math.abs(frame.top * 1.5 - Math.round(frame.top * 1.5))).toBeLessThan(1e-9);
        if (step % 6 === 0) {
          const cached = f.pixels();
          const reference = f.direct();
          // RGBA8 intermediate premultiplication differs by up to three code
          // values; a sub-pixel displacement gives far larger edge errors.
          expect(maxDifference(cached, reference)).toBeLessThanOrEqual(3);
          expect(differing(cached, f.fresh())).toBe(0);
        }
      }
      f.pointer({ type: "up", x: 60 + 24 * 1.37, y: 60, buttons: 0 });
      // Every frame of the drag reuses the raster.
      const after = seen.filter((outcome) => outcome !== "reused");
      expect({ snap, after }).toEqual({ snap, after: [] });
    } finally {
      f.dispose();
    }
  }
});
