import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// A PDF page on the Skia renderer, with real CanvasKit and a fake engine: the
// engine's pixels are painted in the page's box, Find's ranges are marked
// from the text runs, the current one's place is reported, and a drag
// selects text that copies.

import { afterEach, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { PdfPageView } from "../../gui/internal/widgets/pdf-page-view.ts";
import { bindPdfEngine, type PdfDocumentId, type PdfTextRun } from "../pdf.ts";
import type { CanvasPixels } from "./canvas-values-contract.ts";
import type { PdfHighlightPlacement } from "./pdf-page-contract.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

const DOC = 3 as PdfDocumentId;
// A 40×20 page at 100%: two lines of text.
const RUNS: PdfTextRun[] = [
  { text: "abcd", left: 0, top: 0, width: 40, height: 10 },
  { text: "efgh", left: 0, top: 10, width: 40, height: 10 },
];

let release: (() => void) | null = null;
afterEach(() => {
  release?.();
  release = null;
});

/** An engine whose pages are solid green, drawn at the asked scale. */
function engine() {
  const asked: { page: number; scale: number }[] = [];
  release = bindPdfEngine({
    open: () => Promise.reject(new Error("not used")),
    rasterize(document, page, scale): Promise<CanvasPixels> {
      return fixturePromise(() => {
        expect(document).toBe(DOC);
        asked.push({ page, scale });
        const width = Math.round(40 * scale),
          height = Math.round(20 * scale);
        const data = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < data.length; i += 4) data.set([0, 255, 0, 255], i);
        return { width, height, data };
      });
    },
    textRuns() {
      return fixturePromise(() => {
        return RUNS;
      });
    },
  });
  return asked;
}

function fixture(page: PdfPageView) {
  const size = 100;
  const root = new Box()
    .flow("column")
    .w(size)
    .h(size)
    .items("start")
    .background(Color.rgb(255, 255, 255))
    .child(page);
  const surface = requireFixture(
      kit.MakeSurface(size, size),
      "skia-pdf-page.test.ts:67: expected kit.MakeSurface(size, size)",
    ),
    text = new SkiaText(kit, {}),
    renderer = new SkiaWidgetRenderer();
  const clipboard: string[] = [];
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    colorScheme: "light",
    scale: 1,
    editingHost: {
      readClipboard: () => null,
      writeClipboard: (value) => {
        clipboard.push(value);
        return true;
      },
      textInput: () => {},
    },
    environment: {
      metrics: {
        viewportWidth: size,
        viewportHeight: size,
        containingWidth: size,
        containingHeight: size,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    mounted.flush();
  };
  return {
    tree,
    renderer,
    mounted,
    clipboard,
    settle,
    pixel(x: number, y: number) {
      renderer.draw(tree);
      const shot = surface.makeImageSnapshot();
      try {
        return Array.from(
          requireFixture(
            shot.readPixels(x, y, {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-pdf-page.test.ts:115: expected shot.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, }",
          ),
        );
      } finally {
        shot.delete();
      }
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

const green = [0, 255, 0, 255];
const isGreen = (pixel: number[]) => pixel.join() === green.join();

test("a page paints the engine's raster in its box, at the page's scale", async () => {
  const asked = engine();
  const page = new PdfPageView().width(80).height(40).show(DOC, 2, 2);
  const host = fixture(page);
  try {
    await host.settle();
    expect(asked).toEqual([{ page: 2, scale: 2 }]);
    expect(isGreen(host.pixel(5, 35))).toBe(true);
    expect(isGreen(host.pixel(79, 5))).toBe(true);
    expect(isGreen(host.pixel(85, 5))).toBe(false); // outside the page
    // A null document draws nothing.
    page.show(null, 2, 2);
    host.mounted.flush();
    await host.settle();
    expect(isGreen(host.pixel(5, 35))).toBe(false);
  } finally {
    host.dispose();
  }
});

test("Find's ranges are marked from the runs and the current one is reported", async () => {
  engine();
  const placements: PdfHighlightPlacement[] = [];
  const page = new PdfPageView()
    .width(80)
    .height(40)
    .show(DOC, 0, 2)
    .onHighlight((placement) => placements.push(placement));
  const host = fixture(page);
  try {
    await host.settle();
    const plain = host.pixel(70, 30);
    expect(isGreen(plain)).toBe(true);
    // "fg" on the second line is the current match: x 20–60 at 2x, y 20–40.
    page.highlights(
      [
        { start: 0, end: 1 },
        { start: 5, end: 7 },
      ],
      1,
    );
    host.mounted.flush();
    await host.settle();
    expect(placements).toEqual([{ top: 20, height: 20 }]);
    const current = host.pixel(40, 30);
    const other = host.pixel(5, 5);
    expect(isGreen(current)).toBe(false);
    expect(isGreen(other)).toBe(false);
    expect(isGreen(host.pixel(70, 30))).toBe(true); // unmarked text stays as drawn
    // The current match is the stronger wash.
    expect(current[1]).toBeLessThan(other[1]);
    // Asking again reports again, with nothing else changed.
    page.reveal();
    host.mounted.flush();
    await host.settle();
    expect(placements.length).toBe(2);
  } finally {
    host.dispose();
  }
});

test("a drag on the page selects text, and Ctrl+C copies it", async () => {
  engine();
  const page = new PdfPageView().width(80).height(40).show(DOC, 0, 2);
  const host = fixture(page);
  try {
    await host.settle();
    // From "b|" on the first line to "fg|" on the second (2x: 20px a character).
    host.renderer.pointer(host.tree, { type: "down", x: 21, y: 5, pointerId: 1, button: 0 });
    host.renderer.pointer(host.tree, { type: "move", x: 61, y: 25, pointerId: 1, buttons: 1 });
    host.renderer.pointer(host.tree, { type: "up", x: 61, y: 25, pointerId: 1, button: 0 });
    expect(host.tree.textSelection.selectedText()).toBe("bcdefg");
    expect(isGreen(host.pixel(50, 5))).toBe(false); // "c" is selected
    expect(isGreen(host.pixel(70, 30))).toBe(true); // "h" is not
    expect(
      host.renderer.key(host.tree, "c", { ctrl: true, shift: false, alt: false, meta: false }),
    ).toBe(true);
    expect(host.clipboard).toEqual(["bcdefg"]);
    // A press with no drag clears it.
    host.renderer.pointer(host.tree, { type: "down", x: 90, y: 90, pointerId: 1, button: 0 });
    host.renderer.pointer(host.tree, { type: "up", x: 90, y: 90, pointerId: 1, button: 0 });
    expect(host.tree.textSelection.selectedText()).toBe("");
  } finally {
    host.dispose();
  }
});
