// What Skia admits but only partly realizes is reported, once, by name
// (renderer-boundary audit C1, C2; issue #1493).

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { FieldGroup } from "../../gui/internal/widgets/field-group.ts";
import { Link } from "../../gui/internal/widgets/link.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { WidgetNode } from "../../gui/widget-kernel.ts";
import { themePalette } from "../theme-palette.ts";
import {
  diagnoseSkiaPatches,
  diagnoseSkiaSnapshots,
  formatSkiaDegradation,
  SKIA_RECIPE_DISPOSITION,
  SkiaDegradationReporter,
  type SkiaDegradation,
} from "./skia-capability-admission.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTarget } from "./skia-renderer.ts";
import type { PaintRecipe } from "./types.ts";
import { resolveWidgetStyle } from "./widget-defaults.ts";

const recipes = Object.keys(SKIA_RECIPE_DISPOSITION) as PaintRecipe[];
const snapshot = (widget: WidgetNode) => widgetKernel(widget).snapshot();

test("the recipe table matches what Skia's style resolution actually draws", () => {
  const plain = resolveWidgetStyle({}, { recipe: "plain" });
  for (const recipe of recipes) {
    // Progress has a painter of its own rather than typed defaults.
    if (recipe === "progress" || recipe === "progress-chunky") {
      expect(SKIA_RECIPE_DISPOSITION[recipe]).toBe("realized");
      continue;
    }
    const resolved = resolveWidgetStyle({}, { recipe });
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

test("every unrealized recipe is diagnosed; realized and structural ones are not", () => {
  for (const recipe of recipes) {
    const box = new Box(recipe);
    const found = diagnoseSkiaSnapshots([snapshot(box)], "initial-snapshot");
    if (SKIA_RECIPE_DISPOSITION[recipe] === "unrealized")
      expect(found).toEqual([
        {
          type: "degraded-renderer-capability",
          renderer: "skia",
          phase: "initial-snapshot",
          widget: { id: box.id, kind: "box" },
          missing: "recipe-paint",
          recipe,
        },
      ]);
    else expect(found).toEqual([]);
  }
});

test("shared links and forms have no Skia behavior gaps", () => {
  expect(
    diagnoseSkiaSnapshots(
      [
        snapshot(new Link("https://yore.computer/", "Yore")),
        snapshot(new FieldGroup().onSubmit(() => {})),
      ],
      "initial-snapshot",
    ),
  ).toEqual([]);
});

test("patches that introduce a gap on an existing widget are diagnosed", () => {
  const kinds = new Map([
    [1, "box"],
    [2, "link"],
    [3, "form"],
  ] as const);
  const found = diagnoseSkiaPatches(
    [
      { type: "paint", id: 1, changes: { recipe: "card-table-felt" } },
      { type: "paint", id: 1, changes: { recipe: "button" } },
      { type: "content", id: 2, changes: { linkHref: "yore:help" } },
      { type: "interactions", id: 3, changes: { submit: true } },
      { type: "interactions", id: 3, changes: { submit: false } },
      { type: "paint", id: 99, changes: { recipe: "card-table-felt" } },
    ],
    (id) => kinds.get(id as 1 | 2 | 3),
  );
  expect(found.map((value) => [value.widget.id, value.missing, value.recipe])).toEqual([
    [1, "recipe-paint", "card-table-felt"],
  ]);
  expect(found.every((value) => value.phase === "patch")).toBe(true);
});

test("the reporter names each gap once, with the first widget that showed it", () => {
  const seen: SkiaDegradation[] = [];
  const reporter = new SkiaDegradationReporter((value) => seen.push(value));
  const first = new Box("card-pile");
  const second = new Box("card-pile");
  const other = new Box("card-table-felt");
  reporter.report(diagnoseSkiaSnapshots([snapshot(first), snapshot(second)], "initial-snapshot"));
  reporter.report(diagnoseSkiaSnapshots([snapshot(other), snapshot(first)], "inserted-subtree"));
  expect(seen.map((value) => [value.widget.id, value.recipe])).toEqual([
    [first.id, "card-pile"],
    [other.id, "card-table-felt"],
  ]);
  expect(formatSkiaDegradation(seen[0]!)).toBe(
    `[skia-admission] widget ${first.id} (box) uses paint recipe "card-pile": Skia has no ` +
      `paint for this recipe and draws a plain box (missing recipe-paint). Reported once per ` +
      `renderer; later widgets with this gap are not.`,
  );
});

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("a window with degraded widgets still mounts on Skia and reports each gap once", () => {
  const seen: SkiaDegradation[] = [];
  const renderer = new SkiaWidgetRenderer("direct", undefined, (value) => seen.push(value));
  const surface = kit.MakeSurface(80, 80)!;
  const face = readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url));
  const text = new SkiaText(kit, { ui: new Uint8Array(face).buffer });
  const root = new Window({
    frame: { name: "degraded", noTitlebar: true, noResize: true, width: 80, height: 80 },
  });
  const pileA = new Box("card-pile").w(10).h(10);
  const pileB = new Box("card-pile").w(10).h(10);
  const link = new Link("https://yore.computer/", "Yore");
  root.children([pileA, pileB, link]);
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
  try {
    root.mount(renderer, target);
    windowSystem(root).reveal(false);
    const tree = renderer.tree(windowSystem(root).frameId());
    renderer.draw(tree);
    expect(seen.map((value) => [value.widget.id, value.missing, value.recipe])).toEqual([
      [pileA.id, "recipe-paint", "card-pile"],
    ]);

    // Shared submit behavior and a repeated recipe gap add no diagnostics.
    const form = new FieldGroup().onSubmit(() => {});
    root.children([pileA, pileB, link, form, new Box("card-pile")]).flush();
    renderer.draw(tree);
    expect(seen.map((value) => [value.widget.id, value.missing])).toEqual([
      [pileA.id, "recipe-paint"],
    ]);
  } finally {
    root.dispose();
    text.dispose();
    surface.delete();
  }
});
