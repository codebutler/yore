import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

for (const mode of ["row", "column"] as const) {
  test(`collapsed window skips hidden ${mode} text and restores body layout and pixels`, () => {
    const surface = requireFixture(
      kit.MakeSurface(400, 240),
      "skia-window-collapse-text.test.ts:20: expected kit.MakeSurface(400, 240)",
    );
    const text = new SkiaText(kit, { ui: face, mono: face });
    const renderer = new SkiaWidgetRenderer();
    const root = new Window({
      frame: { name: "Frame probe", width: 240, height: 180, noResize: true },
    });
    const caption = new Box().text("Show next tip");
    if (mode === "row") caption.flexRow();
    else caption.flexCol();
    const container = new Box().flexRow().child(caption);
    root.child(container);
    const calls: { text: string; width?: number; intrinsic?: boolean; projectedHidden: boolean }[] =
      [];
    let projectedHidden = false;
    const measure = text.measure.bind(text),
      intrinsic = text.intrinsic.bind(text);
    text.measure = (value, style, width, styled) => {
      calls.push({ text: value, width, projectedHidden });
      return measure(value, style, width, styled);
    };
    text.intrinsic = (value, style, styled) => {
      calls.push({ text: value, intrinsic: true, projectedHidden });
      return intrinsic(value, style, styled);
    };
    const mounted = root.mount(renderer, {
      kit,
      surface,
      text,
      scale: 1,
      palette: themePalette("light"),
      reducedMotion: true,
      environment: {
        typography: { family: "ui", size: 14 },
        metrics: {
          viewportWidth: 400,
          viewportHeight: 240,
          containingWidth: 400,
          containingHeight: 240,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    const tree = renderer.tree(root.frameId());
    const flush = tree.layout.flush.bind(tree.layout);
    tree.layout.flush = (scene, environment) => {
      const previous = projectedHidden;
      projectedHidden = environment.windowPresentation !== undefined;
      try {
        flush(scene, environment);
      } finally {
        projectedHidden = previous;
      }
    };
    const pixels = () => {
      surface.getCanvas().clear(kit.TRANSPARENT);
      renderer.draw(tree);
      return surface.getCanvas().readPixels(0, 0, {
        width: 400,
        height: 240,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      });
    };
    try {
      root.reveal(false);
      const expanded = root.frame();
      const body = tree.rect(root.id);
      const captionRect = tree.layout.get(caption.id).textRect;
      expect(body.width).toBeGreaterThan(0);
      expect(body.height).toBeGreaterThan(0);
      expect(
        requireFixture(captionRect, "skia-window-collapse-text.test.ts:93: expected captionRect")
          .width,
      ).toBeGreaterThan(0);
      const before = pixels();
      for (let i = 0; i < 2; i++) {
        calls.length = 0;
        root.toggleCollapse();
        // The renderer measures expanded geometry before its collapsed pass.
        // Only that expanded pass may measure body text, at its actual width.
        expect(calls.filter((call) => call.text === "Show next tip" && call.width === 0)).toEqual(
          [],
        );
        calls.length = 0;
        expect(root.frame()).toMatchObject({ width: expanded.width, height: 21 });
        expect(tree.rect(root.id)).toMatchObject({ width: 0, height: 0 });
        expect(tree.layout.get(caption.id).textRect).toBeUndefined();
        expect(
          calls.filter((call) => call.text === "Show next tip" && call.projectedHidden),
        ).toEqual([]);
        expect(pixels()).not.toEqual(before);
        root.toggleCollapse();
        expect(root.frame()).toEqual(expanded);
        expect(tree.rect(root.id)).toEqual(body);
        expect(tree.layout.get(caption.id).textRect).toEqual(captionRect);
        expect(tree.scene.get(caption.id).state.content.text).toBe("Show next tip");
        // Collapsing/expanding consecutively can enter the animation bypass.
        // Compare the settled retained frame with the initial retained frame.
        pixels();
        expect(pixels()).toEqual(before);
      }
      root.toggleCollapse();
      calls.length = 0;
      caption.text("Show previous tip");
      root.frame();
      expect(
        calls.filter((call) => call.text === "Show previous tip" && call.projectedHidden),
      ).toEqual([]);
      root.toggleCollapse();
      expect(tree.rect(root.id)).toEqual(body);
      expect(tree.scene.get(caption.id).state.content.text).toBe("Show previous tip");
      expect(
        requireFixture(
          tree.layout.get(caption.id).textRect,
          "skia-window-collapse-text.test.ts:131: expected tree.layout.get(caption.id).textRect",
        ).width,
      ).toBeGreaterThan(0);
      expect(
        requireFixture(
          tree.layout.get(caption.id).textRect,
          "skia-window-collapse-text.test.ts:132: expected tree.layout.get(caption.id).textRect",
        ).height,
      ).toBeGreaterThan(0);
      expect(pixels()).not.toEqual(before);
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
    expect(text.resourceCount).toBe(0);
  });
}
