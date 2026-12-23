// What a native desktop exports, read back by the engine that shows PDFs.
// It needs the native library (YORE_SKIA_FFI_LIBRARY); CanvasKit writes no PDF,
// and is refused.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { loadCoreFontAssets } from "../font-assets.ts";
import { createPdfiumEngine } from "../pdfium/engine.ts";
import type { PrintableSheet, PrintableSheetCell } from "../printable-sheet.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import { SkiaText } from "../renderer/skia-text.ts";
import { bindWorkerHost } from "../worker-host.ts";
import { pdfOfPicture } from "../renderer/document-pages.ts";
import { bindPixelEncodingHost } from "../pixel-encoding.ts";
import { createNativePdfExport } from "./pdf-export.ts";
import { createNativeSkia } from "./skia/ffi.ts";
import { nativeWorkerHost } from "./worker-host.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;
const shots = process.env.YORE_PDF_SHOTS;

const releases: (() => void | Promise<void>)[] = [];
let engine: ReturnType<typeof createPdfiumEngine>;
let exporter: ReturnType<typeof createNativePdfExport>;
let kit: SkiaApi;
beforeAll(async () => {
  releases.push(bindWorkerHost(nativeWorkerHost));
  engine = createPdfiumEngine();
  releases.push(() => engine.dispose());
  if (library) {
    const owner = createNativeSkia(library);
    releases.push(() => {
      owner.dispose();
    });
    ({ kit } = owner);
  } else
    kit = await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
    });
  const fonts = await loadCoreFontAssets((path) =>
    Promise.resolve(
      new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer,
    ),
  );
  const text = new SkiaText(kit, fonts);
  releases.push(() => {
    text.dispose();
  });
  exporter = createNativePdfExport({ kit, text });
}, 60_000);
afterAll(async () => {
  for (const release of releases.reverse()) await release();
});

async function open(pdf: Blob, name: string) {
  const bytes = new Uint8Array(await pdf.arrayBuffer());
  if (shots) {
    mkdirSync(shots, { recursive: true });
    writeFileSync(`${shots}/${name}.pdf`, bytes);
  }
  return engine.engine.open(bytes, { password: () => Promise.resolve(null) });
}
const words = (text: string) => text.split(/\s+/).filter(Boolean);
const cellsOf = (cells: Record<string, PrintableSheetCell>): PrintableSheet => ({ cells });

test.skipIf(library !== undefined)("a renderer without PDF is refused, in words", () => {
  const refused = "PDF export is not available";
  expect(exporter.text("Hello")).rejects.toThrow(refused);
  expect(exporter.sheet({ cells: { A1: { v: 1 } } })).rejects.toThrow(refused);
  expect(exporter.imageSources([])).rejects.toThrow(refused);
});

test.skipIf(library !== undefined)(
  "a rich document on the browser's Skia desktop is pictures of its pages",
  async () => {
    // (What the browser's encoder is asked for; its bytes are not looked at.)
    const asked: number[] = [];
    releases.push(
      bindPixelEncodingHost({
        encodePixels: ({ width, height, data }, { type }) => {
          expect(type).toBe("image/jpeg");
          expect(data.length).toBe(width * height * 4);
          asked.push(data[3] ?? 0);
          return Promise.resolve(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])]));
        },
      }),
    );
    const pdf = await pdfOfPicture(
      kit,
      {
        width: 400,
        height: 1200,
        draw(canvas) {
          canvas.drawRect(kit.XYWHRect(0, 0, 400, 1200), new kit.Paint());
        },
      },
      { pictures: true },
    );
    const document = await open(new Blob([pdf.slice()]), "pictures");
    expect(asked.length).toBeGreaterThan(1);
    // White paper, not nothing.
    expect(asked).toEqual(asked.map(() => 255));
    expect(document.pageSizes).toHaveLength(asked.length);
  },
);

nativeTest(
  "a page of text holds 48 whole lines",
  async () => {
    const lines = Array.from({ length: 49 }, (_, at) => `Line ${String(at + 1)}`);
    const doc = await open(await exporter.text(lines.join("\n")), "text");
    expect(doc.pageSizes).toEqual([
      { width: 612, height: 792 },
      { width: 612, height: 792 },
    ]);
    doc.close();
  },
  60_000,
);

nativeTest(
  "a sheet wider than the page is drawn smaller on it",
  async () => {
    const doc = await open(
      await exporter.sheet(
        cellsOf(
          Object.fromEntries(["A", "M", "Z"].map((at) => [`${at}1`, { v: "wide ".repeat(20) }])),
        ),
      ),
      "wide-sheet",
    );
    expect(doc.pageSizes).toEqual([{ width: 612, height: 792 }]);
    doc.close();
  },
  60_000,
);

nativeTest(
  "every character of a text can be taken out of its PDF again",
  async () => {
    const long = Array.from({ length: 2000 }, (_, at) => `word${String(at)}`).join(" ");
    const source = `Hello, world\n\n\tGrüße — naïve “quotes”\nfile affix if (a !== b && c >= d) => www::x /* -> */\n${long}\nlast`;
    const doc = await open(await exporter.text(source), "text-characters");
    let found = "";
    for (let page = 0; page < doc.pageSizes.length; page++) found += await doc.pageText(page);
    // The space a line is broken at is not drawn, here as in any PDF.
    expect(words(found).join("")).toBe(words(source).join(""));
    expect(found).toContain("word1 word2");
    doc.close();
  },
  60_000,
);

nativeTest(
  "a sheet's cells are text, in their formats, one row to a line",
  async () => {
    const cells: Record<string, PrintableSheetCell> = {
      A1: { v: "Item", bold: true },
      B1: { v: "Price", bold: true, align: "right" },
      A2: { v: "Tea", italic: true },
      B2: { v: 1234.5, fmt: "currency" },
    };
    for (let row = 3; row <= 90; row++) cells[`A${String(row)}`] = { v: `row-${String(row)}` };
    const doc = await open(await exporter.sheet(cellsOf(cells)), "sheet");
    const pages = [];
    for (let page = 0; page < doc.pageSizes.length; page++) pages.push(await doc.pageText(page));
    expect(pages.length).toBeGreaterThan(1);
    // Row by row, each once: one cut by a page's end would be read twice.
    let expected = "AB1ItemPrice2Tea$1,234.50";
    for (let row = 3; row <= 90; row++) expected += `${String(row)}row-${String(row)}`;
    expect(words(pages.join(" ")).join("")).toBe(expected);
    doc.close();
  },
  60_000,
);

nativeTest(
  "a picture fills a page turned as it is, in its own colours",
  async () => {
    const img =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4nGP4z8DwHwQBEPgD/U6VwW8AAAAASUVORK5CYII=";
    const doc = await open(await exporter.imageSources([{ img, width: 2, height: 1 }]), "picture");
    expect(doc.pageSizes).toEqual([{ width: 792, height: 612 }]);
    const { data, width, height } = await engine.engine.rasterize(doc.id, 0, 1);
    const at = (x: number, y: number) =>
      Array.from(
        data.slice((Math.floor(y * height) * width + Math.floor(x * width)) * 4).slice(0, 3),
      );
    expect(at(0.25, 0.5)).not.toEqual([255, 255, 255]);
    expect(at(0.01, 0.01)).toEqual([255, 255, 255]);
    doc.close();
  },
  60_000,
);
