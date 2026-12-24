// A widget and all under it printed by a native desktop: the PDF it hands to
// the print dialog, read back by the engine that shows PDFs. It needs the
// native library (YORE_SKIA_FFI_LIBRARY); CanvasKit writes no PDF.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Color } from "../../std/color.ts";
import { Font } from "../../std/font.ts";
import { canvasPicture, recordPicture } from "../../gui/canvas-surface.ts";
import { Paint } from "../../gui/drawing.ts";
import { PrintDocument, print } from "../../gui/printer.ts";
import type { SlideDocument } from "../../gui/internal/slide-document.ts";
import { Slide } from "../../gui/internal/widgets/slide.ts";
import { providePictureThread } from "../../gui/internal/picture-thread.ts";
import { screenlessEnvironment } from "../../gui/internal/sandbox-environment.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import {
  Box,
  Canvas,
  CodeEditor,
  Icon,
  Input,
  ListView,
  RichTextEditor,
  Text,
  Window,
  run,
} from "../../gui/toolkit.ts";
import type { Widget } from "../../gui/toolkit.ts";
import { pictureReplayThread } from "../drawing/picture-replay.ts";
import { loadCoreFontAssets } from "../font-assets.ts";
import { createPdfiumEngine } from "../pdfium/engine.ts";
import { SkiaText } from "../renderer/skia-text.ts";
import type { SkiaTarget } from "../renderer/skia-renderer-core.ts";
import { SkiaWidgetRenderer } from "../renderer/skia-renderer.ts";
import type { PrintOptions } from "../renderer/types.ts";
import { themePalette } from "../theme-palette.ts";
import { bindWorkerHost } from "../worker-host.ts";
import { createNativeSkia } from "./skia/ffi.ts";
import { nativeWorkerHost } from "./worker-host.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;
const shots = process.env.YORE_PDF_SHOTS;
const file = (path: string) =>
  new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url)));

const releases: (() => void | Promise<void>)[] = [];
let engine: ReturnType<typeof createPdfiumEngine>;
let native: ReturnType<typeof createNativeSkia>;
let text: SkiaText;
beforeAll(async () => {
  if (!library) return;
  releases.push(bindWorkerHost(nativeWorkerHost));
  releases.push(providePictureThread(pictureReplayThread()));
  engine = createPdfiumEngine();
  releases.push(() => engine.dispose());
  native = createNativeSkia(library, undefined, { systemFontFallback: true });
  releases.push(() => {
    native.dispose();
  });
  const fonts = await loadCoreFontAssets((path) => Promise.resolve(file(path).buffer));
  text = new SkiaText(native.kit, fonts);
  releases.push(() => {
    text.dispose();
  });
}, 60_000);
afterAll(async () => {
  for (const release of releases.reverse()) await release();
});

const label = (id: string, value: string) =>
  ({ id, kind: "text", x: 20, y: 20, width: 300, height: 40, text: value }) as const;
const STACK: SlideDocument = {
  version: 1,
  width: 640,
  height: 400,
  backgrounds: [{ id: "bg", objects: [label("deck", "Deck")] }],
  cards: [
    { id: "1", backgroundId: "bg", transition: "none", objects: [] },
    {
      id: "2",
      backgroundId: "bg",
      transition: "none",
      objects: [
        { id: "ok", kind: "button", x: 20, y: 100, width: 80, height: 30, label: "Next" },
        {
          id: "round",
          kind: "shape",
          shape: "ellipse",
          x: 200,
          y: 100,
          width: 200,
          height: 200,
          stroke: "accent",
          strokeWidth: 3,
          fill: "#88aadd",
        },
      ],
    },
  ],
};

/** `root` in a window-sized scene of its own, and what it prints. */
async function printed(
  root: Widget,
  start: (root: Widget) => void,
  name: string,
  /** The page whose red is counted. */
  colored = 0,
): Promise<{
  pages: string[];
  sizes: readonly { width: number; height: number }[];
  raw: string;
  reds: number;
}> {
  const surface = native.kit.MakeSurface(320, 240);
  if (!surface) throw new Error("No surface");
  const prints: Promise<Uint8Array>[] = [];
  const { environment } = screenlessEnvironment();
  const target: SkiaTarget = {
    kit: native.kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("dark"),
    colorScheme: "dark",
    environment: {
      metrics: {
        viewportWidth: 320,
        viewportHeight: 240,
        containingWidth: 320,
        containingHeight: 240,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
    assets: { read: (source: string) => Promise.resolve(file(source)) },
    printDocument: async (layOut, options) => {
      const pdf = layOut(options).then((pages) =>
        pages.pdf().finally(() => {
          pages.release();
        }),
      );
      prints.push(pdf);
      // A host tells of a print that could not be made; here the test does.
      await pdf.catch(() => {});
    },
  };
  const mounted = widgetKernel(root).mount(new SkiaWidgetRenderer(), target, environment);
  try {
    start(root);
    for (let wait = 0; !prints.length && wait < 200; wait++) await Bun.sleep(10);
    const [printing] = prints;
    if (!printing) throw new Error("Nothing was printed");
    const bytes = await printing;
    if (shots) {
      mkdirSync(shots, { recursive: true });
      writeFileSync(`${shots}/${name}.pdf`, bytes);
    }
    const doc = await engine.engine.open(bytes, { password: () => Promise.resolve(null) });
    const pages: string[] = [];
    for (let page = 0; page < doc.pageSizes.length; page++) pages.push(await doc.pageText(page));
    const sizes = doc.pageSizes;
    // How much of a page is the red the tests paint with.
    const { data } = await engine.engine.rasterize(doc.id, colored, 1);
    let reds = 0;
    for (let at = 0; at < data.length; at += 4)
      if (data[at] === 0xcc && data[at + 1] === 0 && data[at + 2] === 0) reds++;
    doc.close();
    return { pages, sizes, reds, raw: new TextDecoder("latin1").decode(bytes) };
  } finally {
    mounted.dispose();
    environment.dispose();
    surface.dispose();
  }
}
/** PDFium gives the lines of a page with nothing between them. */
const words = (value: string) => value.split(/\s+/).filter(Boolean);
const direct = (options: PrintOptions) => (root: Widget) => {
  root.print(options);
};

nativeTest(
  "a program's printed document is text, on the pages it asked for, each line whole",
  async () => {
    const doc = new PrintDocument().font(new Font("", 24, true)).line("Invoice 12");
    doc.font(new Font("code", 14));
    for (let line = 1; line <= 120; line++)
      doc.line(`entry-${String(line)} ${"·".repeat(line % 9)}`);
    doc.pageBreak().line("Thank you");
    const window = new Window();
    const { pages, sizes } = await printed(
      window,
      () => {
        print(doc, { window });
      },
      "printer",
    );
    expect(sizes[0]).toEqual({ width: 612, height: 792 });
    expect(words(pages.at(-1) ?? "").join(" ")).toBe("Thank you");
    // In order and each once: a line cut by a page's end would be read twice.
    expect(pages.join("").match(/entry-\d+/g)).toEqual(
      Array.from({ length: 120 }, (_, at) => `entry-${String(at + 1)}`),
    );
    expect(pages.length).toBeGreaterThan(3);
  },
  60_000,
);

nativeTest(
  "one long text is cut between its lines",
  async () => {
    // (Code is indented with tabs as often as not.)
    const lines = Array.from({ length: 300 }, (_, at) => `\tline-${String(at + 1)}`);
    const { pages } = await printed(
      new Box()
        .h(100)
        .scrollY()
        // A file of code ends in a line break: its last line has nothing in it.
        .child(new Text(`${lines.join("\n")}\n`).style("codeBlock").preWrap()),
      direct({ margin: "narrow", orientation: "landscape" }),
      "listing",
    );
    expect(words(pages.join("")).join("")).toBe(words(lines.join("")).join(""));
  },
  60_000,
);

nativeTest(
  "what comes before a new page leaves no shadow on it",
  async () => {
    const { pages, sizes, reds } = await printed(
      new Box().children([
        new Box().h(40).shadow(Color.hex("#cc0000"), 0, 20, 0),
        new Box().child(new Text("Second")).pageBreakBefore(),
      ]),
      direct({}),
      "break",
      1,
    );
    expect(sizes).toHaveLength(2);
    expect(pages[1]).toBe("Second");
    expect(reds).toBe(0);
  },
  60_000,
);

nativeTest(
  "a stack prints a card to a page",
  async () => {
    const slide = new Slide();
    const { pages, sizes } = await printed(
      new Box().child(slide),
      () => {
        slide.printCards(STACK);
      },
      "slides",
    );
    expect(sizes).toEqual([
      { width: 792, height: 612 },
      { width: 792, height: 612 },
    ]);
    expect(pages.map((page) => words(page).join(" "))).toEqual(["Deck", "DeckNext"]);
  },
  60_000,
);
nativeTest(
  "fields, lists, links, icons and painted pictures are on the paper",
  async () => {
    const canvas = new Canvas().w(80).h(40);
    const root = new Box().children([
      new Input().w(200).value("what was typed"),
      new Text("See ", run("the site").link("https://example.com/a"), " now"),
      new ListView().rows([{ id: "a", label: "First row" }]),
      new Icon("clock"),
      canvas,
    ]);
    canvasPicture(
      canvas,
      recordPicture(80, 40, (painter) => {
        painter.drawRect(0, 0, 80, 40, new Paint().color(Color.hex("#cc0000")));
      }),
    );
    const { pages, raw, reds } = await printed(root, direct({}), "widgets");
    expect(words(pages.join(" ")).join(" ")).toContain("what was typed");
    expect(words(pages.join(" ")).join(" ")).toContain("See the site nowFirst row");
    expect(raw).toContain("/URI (https://example.com/a)");
    // 80 × 40 CSS px are 60 × 30 points.
    expect(reds).toBeGreaterThan(1600);
  },
  60_000,
);

nativeTest(
  "a page prints its words, its links and characters no bundled face has",
  async () => {
    const paragraphs = Array.from({ length: 80 }, (_, at) => `<p>Paragraph ${String(at + 1)}.</p>`);
    const page = new RichTextEditor("word-processor").setHtml(
      `<h1>Report</h1><p>See <a href="https://example.com/b">the source</a>, ${EXTRA}</p>${paragraphs.join("")}`,
    );
    const { pages, raw } = await printed(new Box().w(300).child(page), direct({}), "page");
    const all = pages.join("");
    expect(all).toContain("Report");
    expect(all).toContain("See the source, ");
    expect(all.match(/Paragraph \d+/g)).toHaveLength(80);
    expect(raw).toContain("/URI (https://example.com/b)");
    if (process.env.YORE_SYSTEM_FONTS) expect(all).toContain(EXTRA);
  },
  60_000,
);
/** Drawn by the system's faces, where it has some. */
const EXTRA = "漢字 かな 한글";

nativeTest("what only the screen has is refused, by name", async () => {
  const refused = printed(new Box().child(new CodeEditor()), direct({}), "refused");
  expect(refused).rejects.toThrow("Printing a code-editor is not available here");
  await refused.catch(() => {});
});
