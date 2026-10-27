// PdfPages is shared toolkit code over the host's PDF engine: these drive it
// headless with a fake engine (no renderer, no pdf.js).

import { afterEach, expect, test } from "bun:test";
import { effect } from "../../../std/signal.ts";
import {
  PdfOpenError,
  bindPdfEngine,
  type PdfDocument,
  type PdfDocumentId,
  type PdfOpenOptions,
} from "../../../platform/pdf.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { PdfPages, type PdfFindResults, type PdfLoadError } from "./pdf-pages.ts";

let release: (() => void) | null = null;
afterEach(() => {
  release?.();
  release = null;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeDocument(texts: string[]): PdfDocument & { closed: boolean } {
  return {
    id: 7 as PdfDocumentId,
    pageSizes: texts.map(() => ({ width: 612, height: 792 })),
    closed: false,
    outline: async () => [{ title: "Intro", page: 0, children: [] }],
    pageText: async (page) => texts[page]!,
    close() {
      this.closed = true;
    },
  };
}

/** An engine that opens `document`, after asking `passwords` for a password
 *  until one matches "secret" when `locked`. */
function engine(document: PdfDocument, locked = false) {
  const opened: Uint8Array[] = [];
  release = bindPdfEngine({
    async open(bytes: Uint8Array, options: PdfOpenOptions) {
      opened.push(bytes);
      if (bytes.length === 0) throw new PdfOpenError("invalid", "Invalid PDF structure.");
      if (locked) {
        let retry = false;
        for (;;) {
          const password = await options.password(retry);
          if (password === null) throw new PdfOpenError("password", "");
          if (password === "secret") break;
          retry = true;
        }
      }
      return document;
    },
  });
  return opened;
}

test("a document reports itself before the page in view, and a find given early runs after", async () => {
  const document = fakeDocument(["a needle", "no", "needle and needle"]);
  engine(document);
  const events: string[] = [];
  let found: PdfFindResults | null = null;
  const pdf = new PdfPages()
    .onLoad((doc) => events.push(`load ${doc.pages} ${doc.outline[0]!.title}`))
    .onPageChange((page) => events.push(`page ${page}`))
    .onFindResults((results) => {
      found = results;
    });
  pdf.find("NEEDLE");
  pdf.open(new Uint8Array([1]));
  await settle();
  await settle();
  expect(events.slice(0, 2)).toEqual(["load 3 Intro", "page 0"]);
  expect(pdf.pageCount()).toBe(3);
  expect(found).not.toBeNull();
  expect(found!.query).toBe("NEEDLE");
  expect(found!.matches.map((m) => [m.page, m.match])).toEqual([
    [0, "needle"],
    [2, "needle"],
    [2, "needle"],
  ]);
  expect(found!.current).toBe(0);
  pdf.close();
  expect(document.closed).toBe(true);
  expect(pdf.pageCount()).toBe(0);
});

test("a password is asked for, retried, and a refusal is a load error", async () => {
  const document = fakeDocument(["x"]);
  engine(document, true);
  const asked: boolean[] = [];
  const errors: PdfLoadError[] = [];
  let loaded = 0;
  const pdf = new PdfPages()
    .onPasswordRequest((request) => asked.push(request.retry))
    .onLoadError((error) => errors.push(error))
    .onLoad(() => loaded++);
  pdf.open(new Uint8Array([1]));
  await settle();
  expect(asked).toEqual([false]);
  pdf.password("wrong");
  await settle();
  expect(asked).toEqual([false, true]);
  pdf.password("secret");
  await settle();
  await settle();
  expect(loaded).toBe(1);

  pdf.open(new Uint8Array([1]));
  await settle();
  pdf.cancelPassword();
  await settle();
  expect(errors).toEqual([{ reason: "password", message: "" }]);
  expect(document.closed).toBe(true); // the first document went with the second open
});

test("closing or reopening while a password is asked gives the load up quietly", async () => {
  engine(fakeDocument(["x"]), true);
  const errors: PdfLoadError[] = [];
  let asked = 0;
  const pdf = new PdfPages()
    .onPasswordRequest(() => asked++)
    .onLoadError((error) => errors.push(error));
  pdf.open(new Uint8Array([1]));
  await settle();
  expect(asked).toBe(1);
  pdf.close(); // the engine's password promise settles (null): its load ends
  await settle();
  expect(errors).toEqual([]);
  pdf.open(new Uint8Array([1]));
  await settle();
  pdf.open(new Uint8Array([1]));
  await settle();
  expect(asked).toBe(3);
  expect(errors).toEqual([]);
});

test("an unreadable file is an invalid load error with the engine's message", async () => {
  engine(fakeDocument([]));
  const errors: PdfLoadError[] = [];
  new PdfPages().onLoadError((error) => errors.push(error)).open(new Uint8Array());
  await settle();
  expect(errors).toEqual([{ reason: "invalid", message: "Invalid PDF structure." }]);
});

test("zoom and fit are reported and read back without a document", () => {
  engine(fakeDocument([]));
  const zooms: [number, string | null][] = [];
  const pdf = new PdfPages().onZoomChange((zoom, fit) => zooms.push([zoom, fit]));
  pdf.zoom(2);
  expect(pdf.getFit()).toBeNull();
  expect(pdf.getZoom()).toBe(2);
  pdf.fit("page");
  expect(pdf.getFit()).toBe("page");
  expect(zooms[0]).toEqual([2, null]);
  expect(zooms[1]![1]).toBe("page");
});

test("page dimensions and preview are available without exposing the document", async () => {
  const document = fakeDocument(["a", "b"]);
  engine(document);
  const pdf = new PdfPages();
  const observed: (readonly { width: number; height: number }[] | null)[] = [];
  const stop = effect(() => observed.push(pdf.pageSizes()));
  pdf.open(new Uint8Array([1]));
  await settle();
  expect(observed).toEqual([null, document.pageSizes]);
  const preview = pdf.pagePreview(1, 116);
  expect(preview.getWidth()).toBe(116);
  expect(preview.getHeight()).toBe(150);
  expect(preview.state.content.pdfPage?.document).toBe(document.id);
  pdf.close();
  expect(observed.at(-1)).toBeNull();
  expect(preview.state.content.pdfPage?.document).toBeNull();
  expect(() => pdf.pagePreview(0, 116)).toThrow(RangeError);
  preview.dispose();
  pdf.open(new Uint8Array([2]));
  await settle();
  const second = pdf.pagePreview(0, 100);
  pdf.dispose();
  expect(second.state.content.pdfPage?.document).toBeNull();
  second.dispose();
  stop();
});

test("with no engine bound, opening says so", () => {
  expect(() => new PdfPages().open(new Uint8Array([1]))).toThrow(/No PDF engine is bound/);
});

test("a surface mounted with no UI environment never reaches the engine, and reports a load error", async () => {
  const opened = engine(fakeDocument(["a"]));
  const errors: PdfLoadError[] = [];
  const pdf = new PdfPages().onLoadError((error) => errors.push(error));
  pdf.mount(new RecordingRenderer(), "recording");
  pdf.open(new Uint8Array([1]));
  await settle();
  expect(opened).toHaveLength(0);
  expect(errors).toEqual([{ reason: "invalid", message: "A PDF needs a desktop to open in." }]);
  // In a UI environment it opens.
  const hosted = new PdfPages();
  hosted.mount(new RecordingRenderer(), "recording", recordingEnvironment().environment);
  hosted.open(new Uint8Array([1]));
  await settle();
  expect(opened).toHaveLength(1);
});
