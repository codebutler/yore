// What a host with no document exports, read back by the engine that shows PDFs.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { nativeWorkerHost } from "../native/worker-host.ts";
import { createPdfiumEngine } from "../pdfium/engine.ts";
import { bindWorkerHost } from "../worker-host.ts";
import { jsPdfExportHost } from "./jspdf-export-host.ts";

let release: () => Promise<void> | void = () => {};
let owner: ReturnType<typeof createPdfiumEngine>;
beforeAll(() => {
  release = bindWorkerHost(nativeWorkerHost);
  owner = createPdfiumEngine();
});
afterAll(async () => {
  await owner.dispose();
  await release();
});

const open = async (pdf: Blob) =>
  owner.engine.open(new Uint8Array(await pdf.arrayBuffer()), {
    password: () => Promise.resolve(null),
  });

test("text becomes pages of real text", async () => {
  const lines = Array.from({ length: 60 }, (_, at) => `Line ${String(at + 1)}`);
  const doc = await open(await jsPdfExportHost.text(lines.join("\n")));
  expect(doc.pageSizes).toEqual([
    { width: 612, height: 792 },
    { width: 612, height: 792 },
  ]);
  expect(await doc.pageText(0)).toStartWith("Line 1");
  expect(await doc.pageText(1)).toContain("Line 60");
  doc.close();
}, 60_000);

test("a picture becomes a page that shows it", async () => {
  // Two red pixels side by side.
  const img =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AARAAI/gH/xp559wAAAABJRU5ErkJggg==";
  const doc = await open(await jsPdfExportHost.imageSources([{ img, width: 2, height: 1 }]));
  // It lies the way the picture does.
  expect(doc.pageSizes).toEqual([{ width: 792, height: 612 }]);
  const { width, height, data } = await owner.engine.rasterize(doc.id, 0, 0.25);
  const middle = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
  expect(data.slice(middle, middle + 3)).toEqual(new Uint8ClampedArray([255, 0, 0]));
  expect(data.slice(0, 3)).toEqual(new Uint8ClampedArray([255, 255, 255]));
  doc.close();
}, 60_000);
