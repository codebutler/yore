import { paintExtents } from "./paint-extent.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box, Text, Checkbox } from "../../gui/toolkit.ts";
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
  test(`viewport rejection matches an unculled full paint at scale ${scale}`, () => {
    const surface = kit.MakeSurface(400 * scale, 300 * scale)!;
    const text = new SkiaText(kit, { ui: face });
    const renderer = new SkiaWidgetRenderer();
    let time = 0;
    const rows = Array.from({ length: 300 }, (_, i) => new Text(`Row ${i}`).h(22).flexNone());
    // Clipping is smaller than the window and the backing: window-bounds-only
    // culling would still visit rows between the scroller and window bottoms.
    const scroller = new Box().w(180).h(90).scrollY().flexCol().children(rows);
    const transformed = new Box().w(160).h(20).translate(2, 3).child(new Text("Transformed child"));
    const root = new Window({ frame: { name: "Cull", width: 300, height: 240 } }).child(
      new Box().flexCol().children([scroller, transformed]),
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
    const paint = (unculled: boolean, fullVisibility = true) => {
      saves = 0;
      canvas.quickReject = unculled ? () => false : reject;
      canvas.clear(kit.WHITE);
      canvas.save();
      canvas.scale(scale, scale);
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
          fullVisibility ? (id) => extents.get(id) : false,
        );
      } finally {
        canvas.restore();
      }
      surface.flush();
      return {
        saves,
        pixels: canvas.readPixels(0, 0, {
          width: 400 * scale,
          height: 300 * scale,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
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
      rows[0]!.background(Color.hex("#ff0000")).shadow(Color.hex("#000000"), 4, 2, 8);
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
      const surface = kit.MakeSurface(400, 300)!;
      const text = new SkiaText(kit, { ui: face });
      const renderer = new SkiaWidgetRenderer();
      const rows = Array.from({ length: 300 }, (_, i) =>
        new Box()
          .w(160)
          .h(22)
          .flexNone()
          .background(Color.rgb(i % 255, 60, 100)),
      );
      rows[8]!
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
      const mount = root.mount(renderer, target);
      const tree = renderer.tree(windowed ? windowSystem(root as Window).frameId() : root.id);
      tree.visible = true;
      const paint = tree.painter.paint.bind(tree.painter);
      let saves = 0;
      tree.painter.paint = (...args) => {
        if (unculled) args[7] = false;
        const canvas = args[0],
          save = canvas.save;
        canvas.save = function () {
          saves++;
          return save.call(this);
        };
        try {
          return paint(...args);
        } finally {
          canvas.save = save;
        }
      };
      return {
        tree,
        content,
        rows,
        draw() {
          saves = 0;
          mount.flush();
          tree.flush();
          renderer.drawSurface(target, [tree]);
          return {
            saves,
            pixels: surface.getCanvas().readPixels(0, 0, {
              width: 400,
              height: 300,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            })!,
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
        if (top > 0) expect(a.saves).toBeLessThan(50);
        expect(b.saves).toBeGreaterThan(300);
        await Bun.sleep(0);
      }
      // Geometry and scene revisions both retire the old extent map.
      culled.rows[0]!.h(60);
      full.rows[0]!.h(60);
      expect(culled.draw().pixels).toEqual(full.draw().pixels);
    } finally {
      culled.dispose();
      full.dispose();
    }
  });
