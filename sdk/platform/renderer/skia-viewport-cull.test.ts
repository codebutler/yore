import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { paintExtents } from "./paint-extent.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box, Text, Checkbox, Icon } from "../../gui/toolkit.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { Color } from "../../std/color.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

for (const scale of [1, 1.5, 2])
  test(`viewport and damage culling preserve overflowing glyph ink at scale ${String(scale)}`, async () => {
    const side = 100 * scale;
    const surface = requireFixture(
      kit.MakeSurface(side, side),
      "skia-viewport-cull.test.ts:23: expected kit.MakeSurface(side, side)",
    );
    const text = new SkiaText(kit, {});
    const renderer = new SkiaWidgetRenderer();
    const glyph = new Icon(
      { base: "px-folder", inside: "px-mail", overlay: "px-play" },
      {
        box: 16,
        icon: 40,
        inside: 44,
        overlay: 32,
        overlayOffset: -12,
        badge: 32,
        isAlias: true,
        shadow: Color.rgb(0, 0, 0),
      },
    );
    // Neither this wrapper nor the glyph's layout box intersects the viewport.
    const wrapper = new Box().absolute().left(40).top(105).w(16).h(16).child(glyph);
    const root = new Box()
      .w(100)
      .h(100)
      .relative()
      .children([
        wrapper,
        ...Array.from({ length: 130 }, () => new Box().absolute().left(200).top(200).size(4)),
      ]);
    const mount = root.mount(renderer, {
      kit,
      surface,
      text,
      scale,
      palette: themePalette("light"),
      assets: {
        // Solid artwork reaches every edge of its authored layer rectangle.
        read: () =>
          fixturePromise(() =>
            new TextEncoder().encode(
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>',
            ),
          ),
        rasterizeSvg: () =>
          fixturePromise(() => ({
            width: 24,
            height: 24,
            data: new Uint8ClampedArray(24 * 24 * 4).fill(255),
          })),
      },
      environment: {
        typography: { family: "ui", size: 14 },
        metrics: {
          viewportWidth: 100,
          viewportHeight: 100,
          containingWidth: 100,
          containingHeight: 100,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    const tree = renderer.tree(root.id);
    const canvas = surface.getCanvas();
    const draw = (mode: "full" | "viewport" | "damage") => {
      const extents = paintExtents(tree.scene, tree.layout);
      canvas.clear(kit.WHITE);
      canvas.save();
      canvas.scale(scale, scale);
      try {
        tree.masks.cache.withoutAtlasChanges(() => {
          tree.painter.paint(
            canvas,
            tree.scene,
            tree.layout,
            undefined,
            undefined,
            mode === "damage"
              ? {
                  rect: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
                  extent: (id) => extents.get(id),
                }
              : undefined,
            false,
            mode === "viewport" ? { kind: "node", get: (id) => extents.get(id) } : false,
          );
        });
      } finally {
        canvas.restore();
      }
      return requireFixture(
        canvas.readPixels(0, 0, {
          width: side,
          height: side,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-viewport-cull.test.ts:108: expected canvas.readPixels(0, 0, { width: side, height: side, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace",
      );
    };
    try {
      tree.flush();
      draw("full");
      await Promise.all(tree.masks.cache.entries.values());
      // Keep both arms on the same fallback raster throughout the comparison.
      Object.defineProperty(tree.masks.cache, "atlasEnabled", { value: false, configurable: true });
      for (const [left, top] of [
        [40, 105],
        [-25, 40],
        [40, -25],
      ]) {
        wrapper.left(left).top(top);
        mount.flush();
        tree.flush();
        const reference = draw("full");
        expect(reference.some((value) => value !== 255)).toBe(true);
        expect(draw("viewport")).toEqual(reference);
        expect(draw("damage")).toEqual(reference);
      }
    } finally {
      mount.dispose();
      text.dispose();
      surface.dispose();
    }
  });

for (const scale of [1, 1.5, 2])
  test(`viewport rejection matches an unculled full paint at scale ${String(scale)}`, () => {
    const surface = requireFixture(
      kit.MakeSurface(400 * scale, 300 * scale),
      "skia-viewport-cull.test.ts:144: expected kit.MakeSurface(400 * scale, 300 * scale)",
    );
    const text = new SkiaText(kit, { ui: face });
    const renderer = new SkiaWidgetRenderer();
    let time = 0;
    const rows = Array.from({ length: 300 }, (_, i) =>
      new Text(`Row ${String(i)}`).h(22).flexNone(),
    );
    rows[0].shadow(Color.rgb(0, 0, 0), 8, 6, 14, 3).outline(Color.rgb(200, 0, 0), 2, 3);
    // Clipping is smaller than the window and the backing: window-bounds-only
    // culling would still visit rows between the scroller and window bottoms.
    const scroller = new Box().w(180).h(90).scrollY().flexCol().children(rows);
    const transformed = new Box().w(160).h(20).translate(2, 3).child(new Text("Transformed child"));
    transformed.opacity(0.7);
    scroller.opacity(0.8);
    scroller.brightness(0.9);
    const overflowing = new Box()
      .w(20)
      .h(20)
      .opacity(0.6)
      .child(
        new Box()
          .w(20)
          .h(20)
          .move(45, 0)
          .background(Color.rgb(200, 60, 40))
          .shadow(Color.rgb(0, 0, 0), 8, 6, 14, 3)
          .outline(Color.rgb(30, 100, 200), 2, 3),
      );
    const root = new Window({ frame: { name: "Cull", width: 300, height: 240 } }).child(
      new Box().flexCol().children([scroller, transformed, overflowing]),
    );
    const mount = root.mount(renderer, {
      kit,
      surface,
      text,
      scale,
      palette: themePalette("light"),
      reducedMotion: false,
      clock: { now: () => time },
      environment: {
        typography: { family: "ui", size: 14 },
        metrics: {
          viewportWidth: 400,
          viewportHeight: 300,
          containingWidth: 400,
          containingHeight: 300,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    const tree = renderer.tree(windowSystem(root).frameId());
    root.reveal(false);
    let saves = 0;
    const canvas = surface.getCanvas();
    const save = canvas.save.bind(canvas);
    canvas.save = () => {
      saves++;
      return save();
    };
    const reject = canvas.quickReject.bind(canvas);
    const saveLayer = canvas.saveLayer.bind(canvas);
    let boundedLayers = 0;
    let unboundedLayers = 0;
    const paint = (unculled: boolean, fullVisibility = true) => {
      saves = 0;
      boundedLayers = unboundedLayers = 0;
      canvas.quickReject = unculled ? () => false : reject;
      // The reference also forces unbounded layers, independently of culling.
      canvas.saveLayer = (paint, bounds, ...rest) => {
        if (bounds) boundedLayers++;
        else unboundedLayers++;
        return saveLayer(paint, unculled ? undefined : bounds, ...rest);
      };
      canvas.clear(kit.WHITE);
      canvas.save();
      canvas.scale(scale, scale);
      canvas.translate(13.25, 7.5);
      const extents = paintExtents(tree.scene, tree.layout);
      try {
        tree.painter.paint(
          canvas,
          tree.scene,
          tree.layout,
          undefined,
          undefined,
          undefined,
          false,
          fullVisibility ? { kind: "node", get: (id) => extents.get(id) } : false,
        );
      } finally {
        canvas.restore();
      }
      surface.flush();
      return {
        saves,
        boundedLayers,
        unboundedLayers,
        pixels: requireFixture(
          canvas.readPixels(0, 0, {
            width: 400 * scale,
            height: 300 * scale,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-viewport-cull.test.ts:241: expected canvas.readPixels(0, 0, { width: 400 * scale, height: 300 * scale, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: ",
        ),
      };
    };
    try {
      for (const top of [0, 22, 220, 0]) {
        tree.scrollTo(scroller.id, 0, top);
        mount.flush();
        tree.flush();
        const culled = paint(false),
          full = paint(true);
        expect(culled.pixels).toEqual(full.pixels);
        expect(full.saves).toBeGreaterThan(300);
        expect(culled.saves).toBeLessThan(50);
        expect(culled.boundedLayers).toBeGreaterThan(0);
        expect(culled.unboundedLayers).toBeGreaterThan(0); // Transformed group.
      }
      const regional = paint(false, false);
      expect(regional.saves).toBeGreaterThan(300);
      expect(regional.pixels).toEqual(paint(true).pixels);
      const check = new Checkbox().h(22).flexNone();
      scroller.replaceChildren([check, ...rows]);
      mount.flush();
      tree.flush();
      paint(false);
      check.checked(true);
      mount.flush();
      tree.flush();
      time = 10;
      paint(false);
      expect(tree.painter.animating).toBe(true);
      tree.scrollTo(scroller.id, 0, 220);
      tree.flush();
      time = 20;
      expect(paint(false).saves).toBeGreaterThan(300);
      time = 500;
      paint(false);
      expect(tree.painter.animating).toBe(false);
      expect(paint(false).saves).toBeLessThan(50);
      tree.scrollTo(scroller.id, 0, 0);
      tree.flush();
      time = 600;
      expect(paint(false).pixels).toEqual(paint(true).pixels);
      expect(tree.painter.animating).toBe(false);
      // Transformed descendants cannot be bounded by their untranslated boxes.
      scroller.rotate(5);
      rows[0].background(Color.hex("#ff0000")).shadow(Color.hex("#000000"), 4, 2, 8);
      mount.flush();
      tree.flush();
      expect(paint(false).pixels).toEqual(paint(true).pixels);
    } finally {
      canvas.quickReject = reject;
      mount.dispose();
      text.dispose();
      surface.dispose();
    }
  });

// Compare the production entry point, including the tree's revision-cached
// extents, raster snapshots, sustained direct paint, and display-list roots.
for (const windowed of [true, false])
  test(`production ${windowed ? "window" : "display list"} culling survives scroll and rerecord`, async () => {
    const make = (unculled: boolean) => {
      const surface = requireFixture(
        kit.MakeSurface(400, 300),
        "skia-viewport-cull.test.ts:309: expected kit.MakeSurface(400, 300)",
      );
      const text = new SkiaText(kit, { ui: face });
      const renderer = new SkiaWidgetRenderer();
      const rows = Array.from({ length: 300 }, (_, i) =>
        new Box()
          .w(160)
          .h(22)
          .flexNone()
          .background(Color.rgb(i % 255, 60, 100)),
      );
      rows[8]
        .relative()
        .child(new Box().absolute().left(20).top(80).w(30).h(30).background(Color.hex("#ff0000")));
      const content = new Box().w(180).h(90).scrollY().flexCol().children(rows);
      const root = windowed
        ? new Window({ frame: { name: "Production cull", width: 300, height: 240 } }).child(content)
        : content;
      const target = {
        kit,
        surface,
        text,
        scale: 1,
        palette: themePalette("light"),
        reducedMotion: false,
        left: 13.5,
        top: 7.25,
        environment: {
          typography: { family: "ui" as const, size: 14 },
          metrics: {
            viewportWidth: 400,
            viewportHeight: 300,
            containingWidth: 400,
            containingHeight: 300,
            fontSize: 14,
            characterWidth: 7,
            safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
          },
        },
      };
      const mount = widgetKernel(root).mount(renderer, target);
      const tree = renderer.tree(windowed ? windowSystem(root as Window).frameId() : root.id);
      tree.visible = true;
      const paint = tree.painter.paint.bind(tree.painter);
      let saves = 0;
      let draws = 0;
      let boundedLayers = 0;
      tree.painter.paint = (...args) => {
        if (unculled) args[7] = false;
        const canvas = args[0],
          // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
          // oxlint-disable-next-line typescript/unbound-method
          save = canvas.save,
          // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
          // oxlint-disable-next-line typescript/unbound-method
          drawRect = canvas.drawRect,
          // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
          // oxlint-disable-next-line typescript/unbound-method
          saveLayer = canvas.saveLayer;
        canvas.save = function () {
          saves++;
          return save.call(this);
        };
        canvas.drawRect = function (...rectArgs) {
          draws++;
          drawRect.apply(this, rectArgs);
        };
        canvas.saveLayer = function (paint, bounds, ...rest) {
          if (bounds) boundedLayers++;
          return saveLayer.call(this, paint, bounds, ...rest);
        };
        try {
          {
            paint(...args);
            return;
          }
        } finally {
          canvas.save = save;
          canvas.drawRect = drawRect;
          canvas.saveLayer = saveLayer;
        }
      };
      return {
        tree,
        content,
        rows,
        draw() {
          saves = 0;
          draws = 0;
          boundedLayers = 0;
          mount.flush();
          tree.flush();
          // Each frame paints whole, so the culled one exercises the extents
          // kept across the scroll: unforced, a scroll copies the cached
          // raster and repaints only a strip (skia-scroll-shift.test.ts).
          tree.invalidate();
          renderer.drawSurface(target, [tree]);
          return {
            saves,
            draws,
            boundedLayers,
            pixels: requireFixture(
              surface.getCanvas().readPixels(0, 0, {
                width: 400,
                height: 300,
                colorType: kit.ColorType.RGBA_8888,
                alphaType: kit.AlphaType.Unpremul,
                colorSpace: kit.ColorSpace.SRGB,
              }),
              "skia-viewport-cull.test.ts:387: expected surface.getCanvas().readPixels(0, 0, { width: 400, height: 300, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit",
            ),
          };
        },
        dispose() {
          mount.dispose();
          text.dispose();
          surface.dispose();
        },
      };
    };
    const culled = make(false),
      full = make(true);
    try {
      for (const top of [0, 22, 44, 66, 88, 0]) {
        culled.tree.scrollTo(culled.content.id, 0, top);
        full.tree.scrollTo(full.content.id, 0, top);
        const a = culled.draw(),
          b = full.draw();
        expect(a.pixels).toEqual(b.pixels);
        if (top > 0) {
          expect(a.saves).toBeLessThan(50);
          expect(a.draws).toBeLessThan(50);
        }
        if (windowed && top >= 66) expect(a.boundedLayers).toBe(1);
        expect(b.draws).toBeGreaterThan(300);
        await Bun.sleep(0);
      }
      // Geometry and scene revisions both retire the old extent map.
      culled.rows[0].h(60);
      full.rows[0].h(60);
      expect(culled.draw().pixels).toEqual(full.draw().pixels);
    } finally {
      culled.dispose();
      full.dispose();
    }
  });
