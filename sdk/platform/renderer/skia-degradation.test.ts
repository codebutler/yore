import { required as requireFixture } from "../../std/testing/required.ts";
// Every paint recipe is realized in Skia or only names structure; what Skia
// admits but only partly realizes is reported, once, by name (renderer-boundary
// audit C1, C2; issues #1493, #1508).

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { TextArea } from "../../gui/internal/widgets/text-area.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { themePalette } from "../theme-palette.ts";
import { BASE_CSS } from "./dom/base-styles.ts";
import { RETAINED_CSS } from "./dom/dom-renderer.ts";
import { printSubtreeDocumentCss, printSubtreeShadowCss } from "./dom/print-styles.ts";
import {
  formatSkiaDegradation,
  SKIA_RECIPE_DISPOSITION,
  SkiaDegradationReporter,
  skiaPaintDegradation,
  type SkiaDegradation,
} from "./skia-capability-admission.ts";
import { SkiaText } from "./skia-text.ts";
import { windowPictures } from "./skia-picture-budget.ts";
import { SkiaWidgetRenderer, type SkiaTarget } from "./skia-renderer.ts";
import type { PaintRecipe } from "./types.ts";
import { resolveWidgetStyle } from "./widget-defaults.ts";

const recipes = Object.keys(SKIA_RECIPE_DISPOSITION) as PaintRecipe[];

test("the recipe table matches what Skia's style resolution actually draws", () => {
  const plain = resolveWidgetStyle({}, { recipe: "plain" });
  for (const recipe of recipes) {
    // Progress has a painter of its own rather than typed defaults.
    if (recipe === "progress" || recipe === "progress-chunky") {
      expect(SKIA_RECIPE_DISPOSITION[recipe]).toBe("realized");
      continue;
    }
    // The text-field recipes look like form controls on a text field.
    const kind = recipe === "input" || recipe === "bare-input" ? "text-field" : undefined;
    const resolved = resolveWidgetStyle({}, { recipe }, { kind });
    const { recipe: _recipe, ...paint } = resolved.paint;
    const { recipe: _plain, ...plainPaint } = plain.paint;
    const drawsSomething =
      JSON.stringify(resolved.layout) !== JSON.stringify(plain.layout) ||
      JSON.stringify(paint) !== JSON.stringify(plainPaint);
    expect([recipe, drawsSomething]).toEqual([
      recipe,
      SKIA_RECIPE_DISPOSITION[recipe] === "realized",
    ]);
  }
});

test("a recipe a DOM stylesheet styles is realized, never structural", () => {
  const sheets = [RETAINED_CSS, BASE_CSS, printSubtreeDocumentCss(), printSubtreeShadowCss()].join(
    "\n",
  );
  const styled = new Set<string>();
  for (const match of sheets.matchAll(/data-yore-recipe(\^?)="([a-z-]+)"/g)) {
    // A prefix selector styles every recipe it starts.
    const named = recipes.filter((recipe) =>
      match[1] ? recipe.startsWith(match[2]) : recipe === match[2],
    );
    for (const recipe of named) styled.add(recipe);
  }
  expect(styled.size).toBeGreaterThan(0);
  for (const recipe of styled)
    expect([recipe, SKIA_RECIPE_DISPOSITION[recipe as PaintRecipe]]).toEqual([recipe, "realized"]);
});

test("the reporter names each gap once, with the first widget that showed it", () => {
  const seen: SkiaDegradation[] = [];
  const reporter = new SkiaDegradationReporter((value) => seen.push(value));
  reporter.report([skiaPaintDegradation(7 as never, "vector-canvas", "vector-text")]);
  reporter.report([skiaPaintDegradation(9 as never, "vector-canvas", "vector-text")]);
  expect(seen.map((value) => value.widget.id)).toEqual([7]);
  expect(formatSkiaDegradation(seen[0])).toBe(
    "[skia-admission] widget 7 (vector-canvas) uses text: Skia could not lay out one of its " +
      "text shapes and leaves it out (missing vector-text). Reported once per renderer; later " +
      "widgets with this gap are not.",
  );
});

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("a window of every recipe mounts on Skia with nothing to report", () => {
  const pictureBytesBefore = windowPictures.bytes;
  const seen: SkiaDegradation[] = [];
  const renderer = new SkiaWidgetRenderer("direct", undefined, (value) => seen.push(value));
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-degradation.test.ts:93: expected kit.MakeSurface(80, 80)",
  );
  const face = readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url));
  const text = new SkiaText(kit, { ui: new Uint8Array(face).buffer });
  const root = new Window({
    frame: { name: "recipes", noTitlebar: true, noResize: true, width: 80, height: 80 },
  });
  const boxes = recipes
    .filter((recipe) => !["progress", "progress-chunky", "ruled-note"].includes(recipe))
    .map((recipe) => new Box(recipe).w(4).h(4));
  root.children([...boxes, new TextArea().ruledNote().w(40).h(40)]);
  const target: SkiaTarget = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 80,
        viewportHeight: 80,
        containingWidth: 80,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
    invalidate: () => {},
  };
  let mounted: { dispose(): void } | undefined;
  try {
    mounted = root.mount(renderer, target);
    windowSystem(root).reveal(false);
    renderer.draw(renderer.tree(windowSystem(root).frameId()));
    expect(seen).toEqual([]);
  } finally {
    // Disposing the widget alone leaves the renderer's cached picture charged.
    if (mounted) mounted.dispose();
    else root.dispose();
    text.dispose();
    surface.delete();
  }
  expect(windowPictures.bytes).toBe(pictureBytesBefore);
});
