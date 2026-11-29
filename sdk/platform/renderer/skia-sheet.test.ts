import { required as requireFixture } from "../../std/testing/required.ts";
// Sheet on real CanvasKit (#1514): the grid is ordinary widgets, so Skia
// admits, lays out, paints and routes input to it with no sheet capability.
// The 30 s bound is for a loaded CI host: a real CanvasKit mount, layout and
// paint take about 1 s alone.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Sheet, type SheetFill } from "../../gui/internal/widgets/sheet.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;
const W = 400,
  H = 240;

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

test("Sheet mounts, paints its cells and takes pointer and key input on Skia", async () => {
  const sheet = new Sheet({
    version: 1,
    cells: { A1: { v: "Total", bold: true }, B2: { v: 42 } },
    cols: {},
    rows: {},
    images: [],
  })
    .editable(true)
    .w(W)
    .h(H);
  const fills: SheetFill[] = [];
  sheet.onFill((fill) => fills.push(fill));
  const surface = requireFixture(
    kit.MakeSurface(W, H),
    "skia-sheet.test.ts:43: expected kit.MakeSurface(W, H)",
  );
  const text = new SkiaText(kit, { ui: face });
  const renderer = new SkiaWidgetRenderer();
  const mounted = sheet.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: W,
        viewportHeight: H,
        containingWidth: W,
        containingHeight: H,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(sheet.id);
  try {
    mounted.flush();
    renderer.draw(tree);
    // The scroller's size arrives after the first layout (on a microtask);
    // the window of cells follows it.
    await Promise.resolve();
    mounted.flush();
    renderer.draw(tree);
    // A1's text sits in the first cell, right of the row headers and under
    // the column headers; only the cells in view exist.
    const texts = descendants(sheet).filter((node) => node.kind === "text");
    // 400×240 shows about 5 columns and 9 rows; two more each side.
    const total = requireFixture(
      texts.find((node) => node.state.content.text === "Total"),
      'skia-sheet.test.ts:78: expected texts.find((node) => node.state.content.text === "Total")',
    );
    expect(tree.rect(total.id)).toMatchObject({ left: 36, top: 22, width: 80, height: 22 });
    expect(texts.length).toBeLessThan(120);
    const pixels = surface.makeImageSnapshot();
    const ink = (x: number, y: number, w: number, h: number) => {
      const data = requireFixture(
        pixels.readPixels(x, y, {
          width: w,
          height: h,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-sheet.test.ts:83: expected pixels.readPixels(x, y, { width: w, height: h, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB,",
      );
      return new Set(Array.from({ length: w * h }, (_, i) => data.slice(i * 4, i * 4 + 3).join()))
        .size;
    };
    // The text "Total" paints more colours than an empty cell's interior.
    expect(ink(40, 25, 40, 16)).toBeGreaterThan(ink(200, 70, 40, 16));
    pixels.delete();

    // B2 is at 116..196 × 44..66.
    const press = (type: "down" | "move" | "up", x: number, y: number) =>
      renderer.pointer(tree, {
        type,
        x,
        y,
        pointerId: 1,
        button: 0,
        buttons: type === "up" ? 0 : 1,
      });
    press("down", 150, 55);
    press("up", 150, 55);
    mounted.flush();
    expect(sheet.getActiveCell()).toEqual({ col: 2, row: 2 });

    // F2 edits through the Input (the shared editing session on Skia).
    renderer.key(tree, "F2");
    mounted.flush();
    const editor = requireFixture(
      descendants(sheet).find((node) => node.kind === "text-field"),
      'skia-sheet.test.ts:115: expected descendants(sheet).find((node) => node.kind === "text-field")',
    );
    expect(editor.state.layout.hidden).toBeFalsy();
    expect(editor.state.control.value).toBe("42");
    renderer.key(tree, "Escape");
    mounted.flush();
    expect(editor.state.layout.hidden).toBe(true);

    // The fill handle sits on B2's bottom-right corner; dragging it down fills.
    press("down", 196, 66);
    press("move", 150, 100);
    press("move", 150, 120);
    press("up", 150, 120);
    expect(fills).toEqual([
      {
        origin: { col: 2, row: 2 },
        selection: { start: { col: 2, row: 2 }, end: { col: 2, row: 5 } },
      },
    ]);
    // A virtualized scroll replaces cells in its event handler. Layout should
    // place that final set once, without first placing the discarded cells.
    await Promise.resolve();
    mounted.flush();
    tree.flush();
    const scroller = requireFixture(
      descendants(sheet).find((node) =>
        ["auto", "scroll"].includes(node.state.layout.overflowY ?? ""),
      ),
      'skia-sheet.test.ts:138: expected descendants(sheet).find((node) => ["auto", "scroll"].includes(node.state.layout.overflowY ?? ""), )',
    );
    let layouts = 0;
    const flush = tree.layout.flush.bind(tree.layout);
    tree.layout.flush = (...args) => {
      layouts++;
      {
        flush(...args);
        return;
      }
    };
    for (const top of [44, 88, 132]) {
      layouts = 0;
      scroller.scrollTo(0, top);
      expect(tree.scrollOffsets.get(scroller.id)?.top).toBe(top);
      expect(layouts).toBe(1);
      renderer.draw(tree);
      expect(layouts).toBe(1);
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
}, 30_000);
