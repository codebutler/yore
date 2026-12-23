import { afterAll, beforeEach, expect, jest, test } from "bun:test";
import { bindPdfEngine, type PdfDocumentId, type PdfEngine } from "../../../platform/pdf.ts";
import { DRAWING_LIMIT_MS, DrawingOverrun } from "../../../platform/thumbnails.ts";
import { pdfCover } from "./pdf-cover.ts";

let made: { ended: boolean }[] = [];
let drawing = 0;
let most = 0;
const page = { width: 1, height: 1, data: new Uint8ClampedArray(4) };

/** An engine that never finishes a file whose first byte is 1. */
const apart = () => {
  const one = { ended: false };
  made.push(one);
  const engine = {
    open: ([first]: Uint8Array) =>
      Promise.resolve({
        id: first as PdfDocumentId,
        pageSizes: [{ width: 100, height: 200 }],
        close() {},
      }),
    async rasterize(id: number) {
      most = Math.max(most, ++drawing);
      await (id === 1 ? new Promise(() => {}) : Promise.resolve());
      drawing--;
      return page;
    },
  } as unknown as PdfEngine;
  return {
    engine,
    ready: () => Promise.resolve(),
    dispose() {
      one.ended = true;
      drawing = 0;
      return Promise.resolve();
    },
  };
};
const shown = () => {
  throw new Error("the engine that shows documents was asked");
};
const release = bindPdfEngine({ open: shown, rasterize: shown, textRuns: shown, apart });
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};
const cover = (first: number) =>
  pdfCover(new Uint8Array([first]), 24).catch((error: unknown) => error);

beforeEach(() => {
  jest.useFakeTimers();
  made = [];
});
afterAll(() => {
  jest.useRealTimers();
  release();
});

test("a page that takes too long ends its engine, and the next has a new one", async () => {
  const slow = cover(1);
  const after = cover(2);
  await settle();
  jest.advanceTimersByTime(DRAWING_LIMIT_MS);
  expect(await slow).toBeInstanceOf(DrawingOverrun);
  expect(await after).toBe(page);
  expect(made.map((one) => one.ended)).toEqual([true, false]);
  expect(most).toBe(1);
  // Nothing to draw for a while: that one goes too, and comes back.
  jest.advanceTimersByTime(60_000);
  expect(made[1]?.ended).toBe(true);
  expect(await cover(3)).toBe(page);
  expect(made).toHaveLength(3);
  jest.advanceTimersByTime(60_000);
});

test("the user's own page never waits for one a neighbor may have made", async () => {
  const theirs = pdfCover(new Uint8Array([1]), 24, true).catch((error: unknown) => error);
  await settle();
  expect(await cover(2)).toBe(page);
  expect(made).toHaveLength(2);
  jest.advanceTimersByTime(DRAWING_LIMIT_MS);
  expect(await theirs).toBeInstanceOf(DrawingOverrun);
  expect(made.map((one) => one.ended)).toEqual([true, false]);
  jest.advanceTimersByTime(60_000);
});
