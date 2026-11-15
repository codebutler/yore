import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box, type Widget } from "../../gui/toolkit.ts";
import { TileGrid } from "../../gui/lists.ts";
import { Color } from "../../std/color.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const ids = Array.from({ length: 300 }, (_, index) => String(index));

function tile(widget: Widget, id: string) {
  const index = Number(id);
  widget
    .flexRow()
    .justify("center")
    .p(4)
    .aspectRatio(1)
    .rounded(3)
    .background(Color.rgb(60 + (index % 120), 80, 150))
    .child(
      new Box()
        .w(24)
        .h(24)
        .background(Color.rgb(220, 170 + (index % 60), 70)),
    );
}

function fixture(virtual: boolean, width: number, scale: number) {
  const height = 180;
  const surface = requireFixture(
    kit.MakeSurface(width * scale, height * scale),
    "skia-tile-grid.test.ts:39: expected kit.MakeSurface(width * scale, height * scale)",
  );
  const text = new SkiaText(kit, { ui: face });
  const renderer = new SkiaWidgetRenderer();
  const grid = new TileGrid().overscan(0).onTileNeeded((id, widget) => {
    tile(widget, id);
  });
  const scroller = virtual
    ? grid.keys(ids)
    : new Box()
        .grow()
        .scroll()
        .p(8)
        .relative()
        .child(
          new Box()
            .gridAutoFill(32)
            .gap(4)
            .alignContent("start")
            .justify("start")
            .containLayout()
            .children(
              ids.map((id) => {
                const item = new Box();
                tile(item, id);
                return item;
              }),
            ),
        );
  const root = new Box().w(width).h(height).flexCol().child(scroller);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale,
    palette: themePalette("light"),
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
  });
  const tree = renderer.tree(root.id);
  return {
    tree,
    replace(next: string[]) {
      if (virtual) grid.keys(next);
      else
        scroller.childNodes[0].replaceChildren(
          next.map((id) => {
            const item = new Box();
            tile(item, id);
            return item;
          }),
        );
    },
    scroller,
    grid,
    async draw(top: number) {
      for (let i = 0; i < 4; i++) {
        mounted.flush();
        tree.flush();
        renderer.draw(tree);
        await Promise.resolve();
      }
      tree.scrollTo(scroller.id, 0, top);
      for (let i = 0; i < 4; i++) {
        mounted.flush();
        tree.flush();
        renderer.draw(tree);
        await Promise.resolve();
      }
      return requireFixture(
        surface.getCanvas().readPixels(0, 0, {
          width: width * scale,
          height: height * scale,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-tile-grid.test.ts:115: expected surface.getCanvas().readPixels(0, 0, { width: width * scale, height: height * scale, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpr",
      );
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

for (const scale of [1, 1.5, 2])
  for (const width of [120, 132, 156, 320]) {
    test(`windowed fixed tiles match the full auto-fill grid at ${String(width)}px, scale ${String(scale)}`, async () => {
      const full = fixture(false, width, scale),
        windowed = fixture(true, width, scale);
      try {
        for (const top of [0, 37, 365]) {
          const before = await full.draw(top),
            after = await windowed.draw(top);
          expect(windowed.tree.scene.size).toBeLessThan(full.tree.scene.size / 2);
          expect(windowed.tree.scrollMetrics(windowed.scroller.id)).toEqual(
            full.tree.scrollMetrics(full.scroller.id),
          );
          expect(after).toEqual(before);
        }
      } finally {
        full.dispose();
        windowed.dispose();
      }
    });
  }

test("filtering a scrolled TileGrid clamps the offset and paints the remaining items", async () => {
  const full = fixture(false, 132, 1.5),
    windowed = fixture(true, 132, 1.5);
  try {
    await full.draw(3000);
    await windowed.draw(3000);
    full.replace(["1", "2", "3"]);
    windowed.replace(["1", "2", "3"]);
    const before = await full.draw(3000),
      after = await windowed.draw(3000);
    expect(after).toEqual(before);
    expect(windowed.tree.scrollOffsets.get(windowed.scroller.id)?.top ?? 0).toBe(0);
  } finally {
    full.dispose();
    windowed.dispose();
  }
});
