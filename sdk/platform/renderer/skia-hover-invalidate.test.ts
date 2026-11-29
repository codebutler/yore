import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

// A hover changes only the renderer's pointer presentation: no scene patch,
// no layout move. The host draws when the renderer invalidates, so a hover
// that did not invalidate waited for some unrelated redraw (the taskbar
// clock's once-a-second tick) before it showed.
test("a pointer move that changes the hovered widget asks the host to draw", () => {
  const root = new Box()
    .flow("column")
    .w(120)
    .h(80)
    .gap(8)
    .items("start")
    .background(Color.rgb(255, 255, 255));
  const buttons = [new Button("One").w(100).h(30), new Button("Two").w(100).h(30)];
  root.children(buttons);
  const surface = requireFixture(
    kit.MakeSurface(120, 80),
    "skia-hover-invalidate.test.ts:33: expected kit.MakeSurface(120, 80)",
  );
  const text = new SkiaText(kit, { ui: face });
  const renderer = new SkiaWidgetRenderer();
  let invalidations = 0;
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 120,
        viewportHeight: 80,
        containingWidth: 120,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
    invalidate: () => invalidations++,
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.id);
  try {
    renderer.draw(tree);
    invalidations = 0;
    renderer.pointer(tree, { type: "move", x: 50, y: 15 });
    expect(tree.hover).toBe(buttons[0].id);
    expect(invalidations).toBeGreaterThan(0);

    // Moving within the same widget changes nothing to draw.
    renderer.draw(tree);
    invalidations = 0;
    renderer.pointer(tree, { type: "move", x: 52, y: 16 });
    expect(invalidations).toBe(0);

    renderer.pointer(tree, { type: "move", x: 50, y: 53 });
    expect(tree.hover).toBe(buttons[1].id);
    expect(invalidations).toBeGreaterThan(0);

    renderer.draw(tree);
    invalidations = 0;
    renderer.pointerLeave(tree, 1);
    expect(tree.hover).toBeNull();
    expect(invalidations).toBeGreaterThan(0);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
