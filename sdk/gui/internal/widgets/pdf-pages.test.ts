// PdfPages is shared toolkit code over the host's PDF engine: these drive it
// headless with a fake engine (no renderer, no PDFium).

import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { afterEach, expect, test } from "bun:test";
import { effect } from "../../../std/signal.ts";
import {
  PdfOpenError,
  type PdfDocument,
  type PdfDocumentId,
  type PdfEngine,
  type PdfOpenOptions,
} from "../../../platform/pdf.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { Box } from "./box.ts";
import { PdfPages, type PdfFindResults, type PdfLoadError } from "./pdf-pages.ts";

/** The PDF engine the hosted environments offer (none until a test sets one). */
let current: PdfEngine | null = null;
const environments: ReturnType<typeof recordingEnvironment>[] = [];
afterEach(() => {
  current = null;
  for (const host of environments.splice(0)) host.environment.dispose();
});

/** An environment whose host offers `current` as its PDF engine. */
function pdfHost() {
  const host = recordingEnvironment(320, true, {
    host: {
      sessions: {
        engine: () => null,
        webContent: () => null,
        pdf: () => current,
      },
    },
  });
  environments.push(host);
  return host;
}

/** A PdfPages mounted in an environment that offers the test's engine. */
function hostedPdf(): PdfPages {
  const pdf = new PdfPages();
  const host = pdfHost();
  widgetKernel(pdf).mount(host.renderer, "pdf", host.environment);
  return pdf;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeDocument(texts: string[]): PdfDocument & { closed: boolean } {
  return {
    id: 7 as PdfDocumentId,
    pageSizes: texts.map(() => ({ width: 612, height: 792 })),
    closed: false,
    outline: () => fixturePromise(() => [{ title: "Intro", page: 0, children: [] }]),
    pageText: (page) => fixturePromise(() => texts[page]),
    close() {
      this.closed = true;
    },
  };
}

/** An engine that opens `document`, after asking `passwords` for a password
 *  until one matches "secret" when `locked`. */
function engine(document: PdfDocument, locked = false) {
  const opened: Uint8Array[] = [];
  current = {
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
  };
  return opened;
}

test("a document reports itself before the page in view, and a find given early runs after", async () => {
  const document = fakeDocument(["a needle", "no", "needle and needle"]);
  engine(document);
  const events: string[] = [];
  let found: PdfFindResults | null = null;
  const readFound = (): PdfFindResults | null => found;
  const pdf = hostedPdf()
    .onLoad((doc) => events.push(`load ${String(doc.pages)} ${doc.outline[0].title}`))
    .onPageChange((page) => events.push(`page ${String(page)}`))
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
  expect(
    requiredFixtureValue(
      readFound(),
      "a document reports itself before the page in view, and a find given early runs after requires found",
    ).query,
  ).toBe("NEEDLE");
  expect(
    requiredFixtureValue(
      readFound(),
      "a document reports itself before the page in view, and a find given early runs after requires found",
    ).matches.map((m) => [m.page, m.match]),
  ).toEqual([
    [0, "needle"],
    [2, "needle"],
    [2, "needle"],
  ]);
  expect(
    requiredFixtureValue(
      readFound(),
      "a document reports itself before the page in view, and a find given early runs after requires found",
    ).current,
  ).toBe(0);
  pdf.close();
  expect(document.closed).toBe(true);
  expect(pdf.pageCount()).toBe(0);
});

test("another version keeps the place, and one that cannot be read changes nothing", async () => {
  const first = fakeDocument(["a needle", "needle", "c"]);
  const opened = engine(first);
  const events: string[] = [];
  const errors: PdfLoadError[] = [];
  const pdf = hostedPdf()
    .onLoad((doc) => events.push(`load ${String(doc.pages)}`))
    .onLoadError((error) => errors.push(error))
    .onPageChange((page) => events.push(`page ${String(page)}`))
    .onFindResults((found) => events.push(`match ${String(found.current)}`));
  expect(await pdf.reopen(new Uint8Array([1]))).toBe(true); // as `open`: there was none
  await settle();
  pdf.zoom(2).find("needle");
  await settle();
  pdf.showMatch(1);
  pdf.page(2);
  events.length = 0;

  expect(await pdf.reopen(new Uint8Array())).toBe(false);
  expect([first.closed, pdf.pageCount(), pdf.getPage()]).toEqual([false, 3, 2]);
  expect([errors, events]).toEqual([[], []]);

  const second = fakeDocument(["a needle", "needle", "c", "d"]);
  const again = engine(second);
  expect(await pdf.reopen(new Uint8Array([2]))).toBe(true);
  await settle();
  expect(events).toEqual(["load 4", "page 2", "match 1"]);
  expect([first.closed, pdf.getZoom(), pdf.getPage()]).toEqual([true, 2, 2]);

  engine(fakeDocument(["a"]));
  expect(await pdf.reopen(new Uint8Array([3]))).toBe(true);
  expect([second.closed, pdf.pageCount(), pdf.getPage()]).toEqual([true, 1, 0]);
  expect([opened.length, again.length]).toEqual([2, 1]);
});

test("another version of a document takes the password the first one did", async () => {
  engine(fakeDocument(["x"]), true);
  let asked = 0;
  const pdf = hostedPdf().onPasswordRequest(() => asked++);
  pdf.open(new Uint8Array([1]));
  await settle();
  expect(await pdf.reopen(new Uint8Array([1]))).toBe(false); // it is being typed
  pdf.password("secret");
  await settle();
  await settle();
  expect(await pdf.reopen(new Uint8Array([2]))).toBe(true);
  expect(asked).toBe(1);
});

test("a password is asked for, retried, and a refusal is a load error", async () => {
  const document = fakeDocument(["x"]);
  engine(document, true);
  const asked: boolean[] = [];
  const errors: PdfLoadError[] = [];
  let loaded = 0;
  const pdf = hostedPdf()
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
  const pdf = hostedPdf()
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
  hostedPdf()
    .onLoadError((error) => errors.push(error))
    .open(new Uint8Array());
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
  expect(zooms[1][1]).toBe("page");
});

test("page dimensions and preview are available without exposing the document", async () => {
  const document = fakeDocument(["a", "b"]);
  engine(document);
  const pdf = hostedPdf();
  const observed: (readonly { width: number; height: number }[] | null)[] = [];
  const stop = effect(() => observed.push(pdf.pageSizes()));
  pdf.open(new Uint8Array([1]));
  await settle();
  expect(observed).toEqual([null, document.pageSizes]);
  const preview = pdf.pagePreview(1, 116);
  expect(preview.getWidth()).toBe(116);
  expect(preview.getHeight()).toBe(150);
  expect(widgetKernel(preview).state.content.pdfPage?.document).toBe(document.id);
  pdf.close();
  expect(observed.at(-1)).toBeNull();
  expect(widgetKernel(preview).state.content.pdfPage?.document).toBeNull();
  expect(() => pdf.pagePreview(0, 116)).toThrow(RangeError);
  preview.dispose();
  pdf.open(new Uint8Array([2]));
  await settle();
  const second = pdf.pagePreview(0, 100);
  pdf.dispose();
  expect(widgetKernel(second).state.content.pdfPage?.document).toBeNull();
  second.dispose();
  stop();
});

test("where its host offers no PDF engine, opening reports a load error", async () => {
  const errors: PdfLoadError[] = [];
  const pdf = hostedPdf().onLoadError((error) => errors.push(error));
  pdf.open(new Uint8Array([1]));
  const sandbox = new PdfPages().onLoadError((error) => errors.push(error));
  const host = recordingEnvironment();
  environments.push(host);
  widgetKernel(sandbox).mount(host.renderer, "sandbox", host.environment);
  sandbox.open(new Uint8Array([1]));
  await settle();
  expect(errors).toEqual([
    { reason: "invalid", message: "This desktop has no PDF engine." },
    { reason: "invalid", message: "This desktop has no PDF engine." },
  ]);
});

test("a document opened before the view is mounted opens once it is hosted", async () => {
  const opened = engine(fakeDocument(["a", "b"]));
  const loads: number[] = [];
  const pdf = new PdfPages().onLoad((doc) => loads.push(doc.pages));
  pdf.open(new Uint8Array([1]));
  pdf.open(new Uint8Array([2]));
  expect(pdf.hasDocument()).toBe(true);
  await settle();
  expect(opened).toHaveLength(0);
  const host = pdfHost();
  widgetKernel(pdf).mount(host.renderer, "pdf", host.environment);
  await settle();
  await settle();
  expect(opened.map((bytes) => bytes[0])).toEqual([2]); // only the latest
  expect(loads).toEqual([2]);
});

test("a surface mounted with no UI environment never reaches the engine, and reports a load error", async () => {
  const opened = engine(fakeDocument(["a"]));
  const errors: PdfLoadError[] = [];
  const pdf = new PdfPages().onLoadError((error) => errors.push(error));
  widgetKernel(pdf).mount(new RecordingRenderer(), "recording");
  pdf.open(new Uint8Array([1]));
  await settle();
  expect(opened).toHaveLength(0);
  expect(errors).toEqual([{ reason: "invalid", message: "A PDF needs a desktop to open in." }]);
  // In a UI environment it opens.
  const hosted = hostedPdf();
  hosted.open(new Uint8Array([1]));
  await settle();
  expect(opened).toHaveLength(1);
});

test("a document opened while detached, then mounted on a root with no host, reports a load error", async () => {
  const opened = engine(fakeDocument(["a"]));
  const errors: PdfLoadError[] = [];
  const pdf = new PdfPages().onLoadError((error) => errors.push(error));
  pdf.open(new Uint8Array([1]));
  widgetKernel(pdf).mount(new RecordingRenderer(), "bare");
  await settle();
  await settle();
  expect(opened).toHaveLength(0);
  expect(errors).toEqual([{ reason: "invalid", message: "A PDF needs a desktop to open in." }]);
});

test("pages that fill are as wide as their room, not as their widest page", () => {
  const pdf = new PdfPages().widthSizing("fill").heightSizing("fill");
  new Box().flexCol().child(pdf);
  expect(widgetKernel(pdf).state.layout.minWidth).toEqual({ unit: "px", value: 0 });
  pdf.dispose();
});
