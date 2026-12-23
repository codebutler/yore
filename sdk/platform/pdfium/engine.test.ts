import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bindWorkerHost } from "../worker-host.ts";
import { nativeWorkerHost } from "../native/worker-host.ts";
import { PdfOpenError, type PdfDocument } from "../pdf.ts";
import { createPdfiumEngine } from "./engine.ts";

const welcome = readFileSync(new URL("../../../documents/welcome.pdf", import.meta.url));
const locked = readFileSync(
  new URL("../../../test-fixtures/pdf/locked-welcome.pdf", import.meta.url),
);
const never = () => Promise.resolve(null);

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

test("PDFium opens, extracts, draws and closes a real PDF in its worker", async () => {
  let passwordRequests = 0;
  const doc = await owner.engine.open(welcome, {
    password: () => {
      passwordRequests++;
      return Promise.resolve(null);
    },
  });
  expect(passwordRequests).toBe(0);
  expect(doc.pageSizes).toHaveLength(2);
  expect(doc.pageSizes[0]).toEqual({ width: 612, height: 792 });
  const text = await doc.pageText(0);
  expect(text.includes("Welcome to Viewer")).toBe(true);
  const runs = await owner.engine.textRuns(doc.id, 0);
  expect(runs.map((run) => run.text).join("")).toBe(text);
  expect(runs.some((run) => run.width > 0 && run.height > 0)).toBe(true);
  // Every run lies on the page, and its edges run from 0 to its width.
  for (const run of runs) {
    expect(run.left).toBeGreaterThanOrEqual(-1);
    expect(run.top).toBeGreaterThanOrEqual(-1);
    expect(run.left + run.width).toBeLessThanOrEqual(613);
    expect(run.edges).toHaveLength(run.text.length + 1);
    expect(run.edges?.[0]).toBe(0);
    expect(run.edges?.at(-1)).toBeCloseTo(run.width);
  }
  // The title is the first run, near the top of the page.
  const title = runs.find((run) => run.text.includes("Welcome to Viewer"));
  expect(title?.top).toBeLessThan(200);
  expect(Array.isArray(await doc.outline())).toBe(true);

  const raster = await owner.engine.rasterize(doc.id, 0, 0.25);
  expect([raster.width, raster.height]).toEqual([153, 198]);
  expect(raster.data.length).toBe(153 * 198 * 4);
  // Opaque white paper, ink at the top (the title) more than the bottom.
  expect(raster.data[3]).toBe(255);
  expect([raster.data[0], raster.data[1], raster.data[2]]).toEqual([255, 255, 255]);
  const dark = [0, 0];
  for (let y = 0; y < raster.height; y++)
    for (let x = 0; x < raster.width; x++) {
      const pixel = (y * raster.width + x) * 4;
      if ((raster.data[pixel] ?? 255) < 128) dark[y < raster.height / 2 ? 0 : 1]++;
    }
  expect(dark[0]).toBeGreaterThan((dark[1] ?? 0) * 2);
  const large = await owner.engine.rasterize(doc.id, 0, 2);
  expect([large.width, large.height]).toEqual([1224, 1584]);

  doc.close();
  expect(owner.engine.textRuns(doc.id, 0)).rejects.toThrow("not open");
  expect(owner.engine.rasterize(doc.id, 9, 1)).rejects.toThrow("not open");
}, 60_000);

test("a locked PDF asks for its password until it is right, and a refusal is a password error", async () => {
  const asked: boolean[] = [];
  const doc = await owner.engine.open(locked, {
    password: (retry) => {
      asked.push(retry);
      return Promise.resolve(retry ? "secret" : "wrong");
    },
  });
  expect(asked).toEqual([false, true]);
  expect((await doc.pageText(0)).includes("Welcome to Viewer")).toBe(true);
  doc.close();

  const refused = await owner.engine.open(locked, { password: never }).then(
    () => null,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(PdfOpenError);
  expect((refused as PdfOpenError).reason).toBe("password");
}, 60_000);

test("bytes that are not a PDF, or a broken one, fail to open and leave the worker working", async () => {
  const empty = await owner.engine.open(new Uint8Array(0), { password: never }).then(
    () => null,
    (error: unknown) => error,
  );
  expect(empty).toBeInstanceOf(PdfOpenError);
  expect((empty as PdfOpenError).reason).toBe("invalid");
  // The header, then garbage.
  const broken = new Uint8Array(4096);
  broken.set(new TextEncoder().encode("%PDF-1.7\n"));
  for (let i = 9; i < broken.length; i++) broken[i] = (i * 2654435761) & 0xff;
  const failed = await owner.engine.open(broken, { password: never }).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failed).toBeInstanceOf(PdfOpenError);
  // Half a real document: PDFium repairs what it can or refuses it.
  const half = await owner.engine
    .open(welcome.subarray(0, welcome.length >> 1), {
      password: never,
    })
    .then(
      (doc: PdfDocument) => doc,
      () => null,
    );
  if (half) {
    await owner.engine.rasterize(half.id, 0, 0.5).catch(() => null);
    half.close();
  }
  const doc = await owner.engine.open(welcome, { password: never });
  expect((await doc.pageText(1)).length).toBeGreaterThan(0);
  doc.close();
}, 60_000);

test("ending an engine apart leaves the documents of the first open", async () => {
  const shown = await owner.engine.open(welcome, { password: never });
  const apart = owner.engine.apart?.();
  if (!apart) throw new Error("PDFium makes no engine apart");
  await apart.ready();
  const doc = await apart.engine.open(welcome, { password: never });
  await apart.dispose();
  expect(apart.engine.rasterize(doc.id, 0, 0.1)).rejects.toThrow("not open");
  expect((await owner.engine.rasterize(shown.id, 0, 0.1)).width).toBe(61);
  shown.close();
}, 60_000);
