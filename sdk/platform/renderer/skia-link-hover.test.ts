import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { run } from "../../gui/styled-text.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("a move from one link straight onto another asks for a draw", async () => {
  const width = 240;
  const height = 40;
  const root = new Box()
    .w(width)
    .h(height)
    .child(
      new Text(
        run("first").link("x:a").hover(run().underline()),
        " and ",
        run("second").link("x:b").hover(run().underline()),
      ).onLink(() => {}),
    );
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-link-hover.test.ts:29: expected kit.MakeSurface(width, height)",
  );
  const font = await Bun.file(
    fileURLToPath(new URL("../../../fonts/gf-22.woff2", import.meta.url)),
  ).arrayBuffer();
  const text = new SkiaText(kit, { ui: font });
  const renderer = new SkiaWidgetRenderer();
  let draws = 0;
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: width,
        viewportHeight: height,
        containingWidth: width,
        containingHeight: height,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
    invalidate: () => draws++,
  });
  try {
    const tree = renderer.tree(root.id);
    const move = (x: number) => renderer.pointer(tree, { type: "move", x, y: 8, pointerId: 1 });
    // Find a point over each link along the first line.
    const over: (number | undefined)[] = [];
    for (let x = 1; x < width; x++) {
      move(x);
      const link = tree.hoverLink?.link;
      if (link !== undefined) over[link] ??= x;
    }
    expect(over[0]).toBeDefined();
    expect(over[1]).toBeDefined();
    move(requireFixture(over[0], "skia-link-hover.test.ts:68: expected over[0]"));
    expect(tree.hoverLink?.link).toBe(0);
    const before = draws;
    move(requireFixture(over[1], "skia-link-hover.test.ts:71: expected over[1]"));
    expect(tree.hoverLink?.link).toBe(1);
    expect(draws).toBeGreaterThan(before);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
