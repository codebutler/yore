import { required as requirePresent } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { Box, Text } from "../../sdk/gui/toolkit.ts";
import { Window, windowSystem } from "../../sdk/gui/internal/widgets/window.ts";
import { Color } from "../../sdk/std/color.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { SkiaWidgetRenderer } from "../../sdk/platform/renderer/skia-renderer.ts";
import { installScrollRasterProbe } from "./scroll-raster-probe.ts";

const kit = await init({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

for (const hazard of [
  "gradient",
  "ancestor gradient",
  "overlap",
  "underlap",
  "fractional overlap",
  "filtered overlap",
  "shadow overlap",
  "rounded clip",
  "adjacent chrome",
  "partial clip",
  "transform",
  "group opacity",
] as const)
  for (const scale of [1, 2])
    test(`scroll raster handles stationary ${hazard} at DPR ${String(scale)}`, () => {
      // Transparent gaps expose the stationary backdrop. Moving pixels from the
      // composited window would move it too, even though scene/state is unchanged.
      const rows = Array.from({ length: 20 }, (_, i) =>
        new Text(`Row ${String(i)}`)
          .h(24)
          .flexNone()
          .background(Color.rgb(100, 160, 220).withOpacity(0.3)),
      );
      const scroller = new Box().w(160).h(120).flexNone().scrollY().flexCol().children(rows);
      const body = new Box().relative().w(200).h(150).child(scroller);
      let stationaryWidget: Box | null = null;
      if (hazard !== "adjacent chrome") body.p(4);
      let hazardId = scroller.id;
      if (hazard === "ancestor gradient" || hazard === "partial clip" || hazard === "group opacity")
        hazardId = body.id;
      if (hazard === "gradient" || hazard === "ancestor gradient")
        (hazard === "gradient" ? scroller : body).linearGradient(180, [
          { color: Color.rgb(240, 30, 20), position: 0 },
          { color: Color.rgb(20, 40, 240), position: 100 },
        ]);
      if (hazard === "rounded clip") scroller.rounded(18);
      if (hazard === "partial clip") body.h(80).clip();
      if (hazard === "transform") body.rotate(5);
      if (hazard === "group opacity") body.opacity(0.5);
      if (
        hazard === "overlap" ||
        hazard === "underlap" ||
        hazard === "fractional overlap" ||
        hazard === "filtered overlap" ||
        hazard === "shadow overlap"
      ) {
        const overlay = new Box()
          .absolute()
          .left(30)
          .top(35)
          .w(50)
          .h(20)
          .background(Color.rgb(240, 30, 20));
        if (hazard === "fractional overlap") overlay.left(30.25).top(35.25).w(50.25).h(20.25);
        if (hazard === "filtered overlap") overlay.opacity(0.5);
        if (hazard === "shadow overlap")
          overlay.shadow(Color.rgb(20, 30, 40).withOpacity(0.6), 2, 2, 4);
        hazardId = overlay.id;
        stationaryWidget = overlay;
        body.children(hazard === "underlap" ? [overlay, scroller] : [scroller, overlay]);
      }
      const root = new Window({ frame: { name: "Copy hazards", width: 250, height: 220 } }).child(
        body,
      );
      const surface = requirePresent(
        kit.MakeSurface(400 * scale, 300 * scale),
        "kit.MakeSurface(400 * scale, 300 * scale)",
      );
      const text = new SkiaText(kit, { ui: face });
      const renderer = new SkiaWidgetRenderer();
      const mount = root.mount(renderer, {
        kit,
        surface,
        text,
        scale,
        palette: themePalette("light"),
        reducedMotion: true,
        environment: {
          typography: { family: "ui", size: 14 },
          metrics: {
            viewportWidth: 400,
            viewportHeight: 300,
            containingWidth: 400,
            containingHeight: 300,
            fontSize: 14,
            characterWidth: 7,
            safeArea: { top: 0, left: 0, bottom: 0, right: 0 },
          },
        },
      });
      const tree = renderer.tree(windowSystem(root).frameId());
      root.reveal(false);
      renderer.draw(tree);
      const probe = installScrollRasterProbe(tree, () => scroller.id, "copy", true, "sampled");
      try {
        for (const top of [0, 10, 20, 10, 0]) {
          tree.scrollTo(scroller.id, 0, top);
          renderer.draw(tree);
        }
        expect(probe.stats.maximumDelta).toBe(0);
        const repairable =
          hazard === "overlap" ||
          hazard === "underlap" ||
          hazard === "fractional overlap" ||
          hazard === "filtered overlap" ||
          hazard === "shadow overlap" ||
          hazard === "adjacent chrome";
        if (repairable) {
          expect(probe.stats.copied).toBeGreaterThan(0);
          expect(probe.stats.repairedCopies).toBe(probe.stats.copied);
          expect(probe.stats.verifiedCopies).toBe(probe.stats.copied);
          expect(probe.stats.differingPixels).toBe(0);
          if (stationaryWidget) {
            // Repairs do not waive the existing state-change guard: never
            // shift old stationary pixels when their source changed too.
            const full = probe.stats.full,
              copied = probe.stats.copied;
            stationaryWidget.background(Color.rgb(20, 220, 60));
            mount.flush();
            tree.scrollTo(scroller.id, 0, 10);
            renderer.draw(tree);
            expect(probe.stats.full).toBe(full + 1);
            expect(probe.stats.copied).toBe(copied);
          }
        } else {
          expect(probe.stats.copied).toBe(0);
          const reason =
            hazard === "transform"
              ? "unbounded paint"
              : hazard === "group opacity"
                ? "stationary effect"
                : "stationary pixels";
          expect(probe.stats.fullReasons[reason]).toBeGreaterThan(0);
          if (hazard !== "transform") expect(probe.stats.hazardDetails[0].id).toBe(hazardId);
          expect(probe.stats.full).toBe(5);
        }
        const pixels = () =>
          requirePresent(
            surface.getCanvas().readPixels(0, 0, {
              width: surface.width(),
              height: surface.height(),
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Premul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "surface.getCanvas().readPixels(0, 0, {\n            width: surface.width(),\n            height: surface.height(),\n            colorType: kit.ColorType.RGBA_8888,\n            alphaType: kit.AlphaType.Premul,\n            colorSpace: kit.ColorSpace.SRGB,\n          })",
          );
        const actual = pixels();
        probe.stop();
        renderer.draw(tree);
        const expected = pixels();
        expect(actual.length).toBe(400 * 300 * 4 * scale * scale);
        expect(actual.every((value, i) => value === expected[i])).toBe(true);
      } finally {
        probe.stop();
        mount.dispose();
        text.dispose();
        surface.dispose();
      }
    });

for (const policy of ["strict", "offscreen", "sampled"] as const)
  for (const scale of [1, 1.5, 2])
    test(`scroll raster experiment preserves pixels and restores hooks at DPR ${String(scale)} (${policy})`, () => {
      const rows = Array.from({ length: 30 }, (_, i) =>
        new Text(`Row ${String(i)}`)
          .h(24)
          .flexNone()
          .background(Color.rgb(i % 2 ? 210 : 230, 220, 240)),
      );
      // Keep this positive fixture outside stationary chrome's conservative
      // paint fringe. The adjacent case above verifies the fallback at that edge.
      const scroller = new Box().w(160).h(120).mT(4).scrollY().flexCol().children(rows);
      const root = new Window({ frame: { name: "Scroll copy", width: 250, height: 220 } }).child(
        scroller,
      );
      const surface = requirePresent(
        kit.MakeSurface(400 * scale, 300 * scale),
        "kit.MakeSurface(400 * scale, 300 * scale)",
      );
      const text = new SkiaText(kit, { ui: face });
      const renderer = new SkiaWidgetRenderer();
      let frameRequests = 0;
      const mount = root.mount(renderer, {
        kit,
        surface,
        text,
        scale,
        palette: themePalette("light"),
        reducedMotion: true,
        invalidate: () => frameRequests++,
        environment: {
          typography: { family: "ui", size: 14 },
          metrics: {
            viewportWidth: 400,
            viewportHeight: 300,
            containingWidth: 400,
            containingHeight: 300,
            fontSize: 14,
            characterWidth: 7,
            safeArea: { top: 0, left: 0, bottom: 0, right: 0 },
          },
        },
      });
      const tree = renderer.tree(windowSystem(root).frameId());
      root.reveal(false);
      renderer.draw(tree);
      const methods = [
        // Exact method identity checks verify probe stop restores the original functions.
        // oxlint-disable-next-line typescript/unbound-method
        tree.prepare,
        // Exact method identity checks verify probe stop restores the original functions.
        // oxlint-disable-next-line typescript/unbound-method
        tree.blit,
        // Exact method identity checks verify probe stop restores the original functions.
        // oxlint-disable-next-line typescript/unbound-method
        tree.scrollTo,
        // Exact method identity checks verify probe stop restores the original functions.
        // oxlint-disable-next-line typescript/unbound-method
        tree.invalidate,
        // Exact method identity checks verify probe stop restores the original functions.
        // oxlint-disable-next-line typescript/unbound-method
        tree.invalidateNode,
      ];
      const measure = policy === "sampled";
      const probe = installScrollRasterProbe(
        tree,
        () => scroller.id,
        "copy",
        true,
        policy,
        measure,
      );
      const draw = (top: number) => {
        tree.scrollTo(scroller.id, 0, top);
        renderer.draw(tree);
      };
      try {
        for (const offset of [0, 10, 30, 50, 70, 60, 30, 0]) draw(offset);
        if (scale === 1.5) {
          // This fixture's client edges land between physical pixels. Keep the
          // full route rather than move an antialiased edge by image sampling.
          expect(probe.stats.copied).toBe(0);
          expect(probe.stats.fullReasons.fractional).toBeGreaterThan(0);
        } else expect(probe.stats.copied).toBeGreaterThan(3);
        expect(probe.stats.verified).toBe(probe.stats.copied + probe.stats.reused);
        expect(probe.stats.maximumDelta).toBe(0);
        expect(probe.stats.differingPixels).toBe(0);
        for (const frame of probe.stats.frames) {
          if (!measure) expect(frame.timings).toBeUndefined();
          else {
            const { totalMs, ...parts } = requirePresent(frame.timings, "frame.timings");
            expect(Object.values(parts).every((ms) => Number.isFinite(ms) && ms >= 0)).toBe(true);
            expect(Object.values(parts).reduce((sum, ms) => sum + ms, 0)).toBeCloseTo(totalMs, 5);
          }
        }
        if (policy !== "strict" && scale !== 1.5) {
          const copied = probe.stats.copied;
          rows[29].background(Color.rgb(40, 200, 10));
          mount.flush();
          draw(10);
          expect(probe.stats.copied).toBe(copied + 1);
          const added = new Text("Offscreen addition").h(24).flexNone();
          rows.push(added);
          scroller.children(rows);
          mount.flush();
          draw(20);
          expect(probe.stats.copied).toBe(copied + 2);
          tree.invalidateNode(rows[29].id);
          draw(30);
          expect(probe.stats.copied).toBe(copied + 3);
          expect(probe.stats.ignoredChanges).toBeGreaterThan(0);
          expect(probe.stats.maximumDelta).toBe(0);
        }
        const full = probe.stats.full;
        rows[2].background(Color.rgb(220, 40, 10));
        mount.flush();
        draw(40);
        expect(probe.stats.full).toBe(full + 1);
        if (policy !== "strict" && scale !== 1.5) {
          const full = probe.stats.full;
          rows[3].h(26);
          mount.flush();
          draw(50);
          expect(probe.stats.full).toBe(full + 1);
          scroller.children([rows[1], rows[0], ...rows.slice(2)]);
          mount.flush();
          draw(60);
          expect(probe.stats.full).toBe(full + 2);
          tree.invalidateNode(rows[3].id);
          draw(70);
          expect(probe.stats.full).toBe(full + 3);
          tree.invalidate();
          draw(80);
          expect(probe.stats.full).toBe(full + 4);
        }
        if (policy === "sampled" && scale !== 1.5) {
          // Use the real paint collector with controlled dependency versions.
          // The WebGL oracle separately exercises actual atlas transitions.
          const cache = tree.masks.cache;
          // Forward paint.apply(this,args) and restore the exact original in finally.
          // oxlint-disable-next-line typescript/unbound-method
          const paint = tree.painter.paint;
          tree.painter.paint = function (...args) {
            cache.noteAtlasVariant("scroll-probe-visible");
            paint.apply(this, args);
          };
          try {
            tree.invalidate();
            draw(80);
            const full = probe.stats.full,
              reused = probe.stats.reused;
            draw(80);
            expect(probe.stats.reused).toBe(reused + 1);
            cache.atlasRevision++;
            cache.atlasVersions.set("scroll-probe-unrelated", 1);
            draw(80);
            expect(probe.stats.reused).toBe(reused + 2);
            expect(probe.stats.full).toBe(full);
            cache.atlasRevision++;
            cache.atlasVersions.set("scroll-probe-visible", 1);
            draw(80);
            expect(probe.stats.full).toBe(full + 1);
            expect(probe.stats.fullReasons["atlas dependency"]).toBe(1);
            // Partial copies must retain dependencies of untouched pixels.
            tree.painter.paint = paint;
            draw(90);
            cache.atlasRevision++;
            cache.atlasVersions.set("scroll-probe-visible", 2);
            draw(90);
            expect(probe.stats.full).toBe(full + 2);
            const reuseCount = probe.stats.reused;
            draw(90);
            expect(probe.stats.reused).toBe(reuseCount + 1);
            rows[4].background(Color.rgb(10, 40, 220));
            mount.flush();
            draw(90);
            expect(probe.stats.full).toBe(full + 3);
            tree.painter.paint = function (...args) {
              cache.noteAtlasVariant("scroll-probe-visible");
              paint.apply(this, args);
            };
            tree.invalidate();
            draw(90);
            let changeDuringPaint = true;
            tree.painter.paint = function (...args) {
              cache.noteAtlasVariant("scroll-probe-visible");
              if (args[5] && changeDuringPaint) {
                changeDuringPaint = false;
                cache.atlasRevision++;
                cache.atlasVersions.set("scroll-probe-visible", 3);
              }
              paint.apply(this, args);
            };
            const copies = probe.stats.copied;
            draw(100);
            expect(probe.stats.full).toBe(full + 5);
            expect(probe.stats.copied).toBe(copies);
            expect(probe.stats.fullReasons["atlas changed during paint"]).toBe(1);
            expect(probe.stats.verifiedReuses).toBe(probe.stats.reused);
            expect(probe.stats.verifiedCopies).toBe(probe.stats.copied);
            expect(probe.stats.maximumDelta).toBe(0);
          } finally {
            tree.painter.paint = paint;
            cache.atlasVersions.delete("scroll-probe-visible");
            cache.atlasVersions.delete("scroll-probe-unrelated");
          }
          // Drop the synthetic dependency before testing the next independent guard.
          draw(100);
          const requested = frameRequests,
            verified = probe.stats.verified,
            full = probe.stats.full;
          expect(probe.verifyNextPaint()).toBe(verified);
          expect(frameRequests).toBe(requested + 1);
          renderer.draw(tree);
          expect(probe.stats.verified).toBe(verified + 1);
          expect(probe.stats.frames.at(-1)?.reused).toBe(true);
          expect(probe.stats.full).toBe(full);
        }
        // A subpixel displacement cannot be copied without resampling.
        draw(10.25);
        expect(probe.stats.fullReasons.fractional).toBeGreaterThan(0);
        probe.stop();
        probe.stop();
        expect([
          // Exact method identity checks verify probe stop restores the original functions.
          // oxlint-disable-next-line typescript/unbound-method
          tree.prepare,
          // Exact method identity checks verify probe stop restores the original functions.
          // oxlint-disable-next-line typescript/unbound-method
          tree.blit,
          // Exact method identity checks verify probe stop restores the original functions.
          // oxlint-disable-next-line typescript/unbound-method
          tree.scrollTo,
          // Exact method identity checks verify probe stop restores the original functions.
          // oxlint-disable-next-line typescript/unbound-method
          tree.invalidate,
          // Exact method identity checks verify probe stop restores the original functions.
          // oxlint-disable-next-line typescript/unbound-method
          tree.invalidateNode,
        ]).toEqual(methods);
        for (const key of ["prepare", "blit", "scrollTo", "invalidate", "invalidateNode"])
          expect(Object.hasOwn(tree, key)).toBe(false);
        renderer.draw(tree);
        const pixels = () =>
          surface.getCanvas().readPixels(0, 0, {
            width: surface.width(),
            height: surface.height(),
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Premul,
            colorSpace: kit.ColorSpace.SRGB,
          });
        const expected = pixels();
        const control = installScrollRasterProbe(tree, () => scroller.id, "full", false, policy);
        try {
          renderer.draw(tree);
          const actual = requirePresent(pixels(), "pixels()");
          expect(
            actual.every((value, i) => value === requirePresent(expected, "expected")[i]),
          ).toBe(true);
          expect(control.stats.full).toBe(1);
          expect(control.stats.copied).toBe(0);
        } finally {
          control.stop();
        }
      } finally {
        probe.stop();
        mount.dispose();
        text.dispose();
        surface.dispose();
      }
    });
