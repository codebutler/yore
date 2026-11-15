import { requiredValue as checkedInvariant } from "../required-value.ts";
import { itemAt } from "../../std/array.ts";
// sdk/platform/vendors/pdfjs.ts — pdf.js, in two halves.
//
// The ENGINE (`pdfjsEngine`, bound by the browser host as its PdfEngine,
// sdk/platform/pdf.ts): opens a document in pdf.js's worker, asks for its
// password through the caller, and answers page sizes, the table of contents
// and page text as values. Open documents live in a private registry keyed by
// their id; nothing pdf.js leaves this file.
//
// The PAGE SURFACE (`createPdfPageSurface`, the DOM renderer's realization of
// the `pdf-page` kind, renderer/pdf-page-contract.ts): draws ONE page of an
// open document at a scale into a canvas, lays pdf.js's text layer over it for
// selection, and marks the text ranges it is given. Which pages are drawn,
// when, how they are laid out, zoom, fit and Find are the shared viewer's
// (sdk/gui PdfPages and app-owned previews).
//
// Why the page gets real DOM rather than the GUI `Canvas`: (1)
// `TextLayer.render()` builds its own live `<span>` tree straight into a
// container, styled by rules only pdf.js's stylesheet defines; (2)
// `page.render()` draws into a genuine on-DOM `CanvasRenderingContext2D` — the
// parse runs in pdf.js's worker, and the pixels never round-trip through
// `getImageData`/`putImageData` on the main thread; (3) the highlight walk is
// `Range`-based.

import { PdfOpenError } from "../pdf.ts";
import type {
  PdfDocument,
  PdfDocumentId,
  PdfEngine,
  PdfOpenOptions,
  PdfOutlineEntry,
  PdfPageSize,
  PdfTextRun,
} from "../pdf.ts";
import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import { workerHost, type OwnedWorker } from "../worker-host.ts";
import { installPdfjsShims } from "./pdfjs-shims.ts";
import {
  PDF_PAGE_DEFAULT,
  type PdfHighlightPlacement,
  type PdfPageState,
  type PdfTextRange,
} from "../renderer/pdf-page-contract.ts";

const MAX_DPR = 2; // cap canvas backing scale to bound memory

// pdf.js's TextLayer.render() positions each span with INLINE styles that
// only make sense combined with pdf.js's own base rules (per-span
// `--font-height`/`--scale-x`/`--rotate` custom props, consumed by a
// `calc()`/`transform` rule on the PARENT selector) — this is the toolkit's
// one sanctioned "third party's own injected DOM the toolkit doesn't own"
// case (CodeMirror's `.cm-editor` is the other). Adapted verbatim from
// pdf.js's web/pdf_viewer.css. Adopted once per root (a window body's shadow
// root) by the first page surface that lays text out in it.
const TEXT_LAYER_CSS = `
.textLayer {
  position: absolute;
  inset: 0;
  overflow: clip;
  opacity: 1;
  line-height: 1;
  text-size-adjust: none;
  forced-color-adjust: none;
  transform-origin: 0 0;
  z-index: 2;
  --total-scale-factor: 1;
  --min-font-size: 1;
  --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv: calc(1 / var(--min-font-size));
}
/* The desktop's elements are unselectable; a page's text is not. */
.textLayer,
.textLayer * {
  user-select: text;
  -webkit-user-select: text;
}
.textLayer :is(span, br) {
  color: transparent;
  position: absolute;
  white-space: pre;
  cursor: var(--cursor-text);
  transform-origin: 0 0;
}
.textLayer > :not(.markedContent),
.textLayer .markedContent span:not(.markedContent) {
  z-index: 1;
  --font-height: 0;
  font-size: calc(var(--text-scale-factor) * var(--font-height));
  --scale-x: 1;
  --rotate: 0deg;
  transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
}
.textLayer .markedContent { display: contents; }
.textLayer ::selection { background: rgb(var(--c-accent) / 0.3); }
.textLayer br::selection { background: transparent; }
.textLayer mark.viewer-hit {
  background-color: rgb(var(--c-accent) / 0.35);
  color: transparent;
  border-radius: 2px;
}
.textLayer mark.viewer-hit.is-current {
  background-color: rgb(var(--c-accent) / 0.65);
}
`;

// ── structural slices of pdf.js — only what this file calls ──
interface PdfViewport {
  readonly width: number;
  readonly height: number;
  readonly transform: readonly number[];
}
interface PdfRenderTask {
  promise: Promise<void>;
  cancel(): void;
}
interface PdfTextContent {
  items: Array<{
    str?: string;
    hasEOL?: boolean;
    transform?: number[];
    width?: number;
    height?: number;
    fontName?: string;
  }>;
  styles: Record<
    string,
    { ascent?: number; descent?: number; vertical?: boolean; fontFamily?: string }
  >;
}
interface PdfPage {
  getViewport(o: { scale: number }): PdfViewport;
  getTextContent(): Promise<PdfTextContent>;
  render(o: {
    canvasContext: CanvasRenderingContext2D | null;
    viewport: PdfViewport;
    transform?: number[];
  }): PdfRenderTask;
}
interface PdfOutlineItem {
  title?: string;
  dest?: unknown;
  items?: PdfOutlineItem[];
}
interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  destroy(): void;
  getOutline(): Promise<PdfOutlineItem[] | null>;
  getDestination(s: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
}
interface PdfLoadTask {
  promise: Promise<PdfDoc>;
  onPassword?: (update: (password: string) => void, reason: number) => void;
  destroy(): void;
}
interface PdfjsModule {
  getDocument(o: Record<string, unknown>): PdfLoadTask;
  GlobalWorkerOptions: { workerSrc: string };
  TextLayer: new (o: {
    textContentSource: PdfTextContent;
    container: HTMLElement;
    viewport: PdfViewport;
  }) => { render(): Promise<void> };
}

// The worker + lazily fetched decoders/fonts/ICC profiles sit alongside the
// bundle (copied verbatim by vendor/build.sh), resolved off this module's URL
// so it works wherever the site is served from.
const VENDOR = new URL("../../../vendor/pdfjs/", import.meta.url);
const ASSET_URLS = {
  wasmUrl: new URL("wasm/", VENDOR).href,
  iccUrl: new URL("iccs/", VENDOR).href,
  standardFontDataUrl: new URL("standard_fonts/", VENDOR).href,
};

let pdfjsModule: Promise<PdfjsModule> | null = null;
/** pdf.js initializes DOMMatrix-backed globals when it is evaluated, so it
 *  loads on the first document: the renderer stays importable headless. */
function pdfjs(): Promise<PdfjsModule> {
  pdfjsModule ??= (async () => {
    installPdfjsShims();
    const module = (await import("../../../vendor/pdfjs/pdfjs.mjs")) as unknown as PdfjsModule;
    module.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.mjs", VENDOR).href;
    return module;
  })();
  return pdfjsModule;
}

// ── the engine ──

/** An open document's pdf.js side, private to this file. */
interface OpenDocument {
  readonly doc: PdfDoc;
  /** Each page's text content, fetched once (Find and the text layer share it). */
  readonly textContent: Map<number, Promise<PdfTextContent>>;
  /** The file and the password that opened it: the raster worker opens its
   *  own copy the first time it draws one of its pages. */
  readonly bytes: Uint8Array;
  readonly password: string | null;
  /** Whether the raster worker has the document. */
  rasterOpen: boolean;
}

const documents = new Map<PdfDocumentId, OpenDocument>();
let nextDocumentId = 1;

function destroyQuietly(target: { destroy(): void } | null): void {
  try {
    target?.destroy();
  } catch {
    /* ignore */
  }
}

function textContentOf(open: OpenDocument, page: number): Promise<PdfTextContent> {
  let content = open.textContent.get(page);
  if (!content) {
    content = open.doc.getPage(page + 1).then((p) => p.getTextContent());
    open.textContent.set(page, content);
    content.catch(() => open.textContent.delete(page));
  }
  return content;
}

async function outlineOf(doc: PdfDoc): Promise<PdfOutlineEntry[]> {
  let outline: PdfOutlineItem[] | null = null;
  try {
    outline = await doc.getOutline();
  } catch {
    /* no outline */
  }
  if (!outline?.length) return [];
  const toEntries = (items: PdfOutlineItem[]): Promise<PdfOutlineEntry[]> =>
    Promise.all(
      items.map(async (item) => ({
        title: item.title || "Untitled",
        page: await resolveDest(doc, item.dest),
        children: item.items?.length ? await toEntries(item.items) : [],
      })),
    );
  return toEntries(outline);
}

async function resolveDest(doc: PdfDoc, dest: unknown): Promise<number | null> {
  if (!dest) return null;
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit[0]) return null;
    return await doc.getPageIndex(explicit[0]);
  } catch {
    return null;
  }
}

async function open(bytes: Uint8Array, options: PdfOpenOptions): Promise<PdfDocument> {
  const module = await pdfjs();
  // pdf.js transfers what it is given to its worker; the caller keeps its bytes.
  const task = module.getDocument({ data: bytes.slice(), ...ASSET_URLS });
  let refused = false;
  const wasRefused = () => refused;
  let given: string | null = null;
  task.onPassword = (update, reason) => {
    void options.password(reason === 2).then((password) => {
      if (password == null) {
        refused = true;
        destroyQuietly(task);
      } else {
        given = password;
        update(password);
      }
    });
  };
  let doc: PdfDoc;
  try {
    doc = await task.promise;
  } catch (err) {
    if (wasRefused()) throw new PdfOpenError("password", "");
    throw new PdfOpenError("invalid", (err as { message?: string } | null)?.message ?? "");
  }
  const pageSizes: PdfPageSize[] = [];
  try {
    for (let i = 0; i < doc.numPages; i++) {
      const vp = (await doc.getPage(i + 1)).getViewport({ scale: 1 });
      pageSizes.push({ width: vp.width, height: vp.height });
    }
  } catch (err) {
    destroyQuietly(doc);
    throw new PdfOpenError("invalid", (err as { message?: string } | null)?.message ?? "");
  }
  const id = nextDocumentId++ as PdfDocumentId;
  const record: OpenDocument = {
    doc,
    textContent: new Map(),
    bytes: bytes.slice(),
    password: given,
    rasterOpen: false,
  };
  documents.set(id, record);
  let outline: Promise<PdfOutlineEntry[]> | null = null;
  return {
    id,
    pageSizes,
    outline: () => (outline ??= outlineOf(doc)),
    async pageText(page) {
      const content = await textContentOf(record, page);
      return content.items.map((item) => item.str ?? "").join("");
    },
    close() {
      if (documents.get(id) !== record) return;
      documents.delete(id);
      destroyQuietly(doc);
      if (record.rasterOpen) rasterWorker?.worker.postMessage({ type: "close", doc: id });
    },
  };
}

function openDocument(id: PdfDocumentId, page: number): OpenDocument {
  const record = documents.get(id);
  if (!record) throw new Error(`PDF document ${String(id)} is not open`);
  if (!Number.isInteger(page) || page < 0 || page >= record.doc.numPages)
    throw new Error(`PDF document ${String(id)} has no page ${String(page)}`);
  return record;
}

/** pdf.js's default font ascent when a font says nothing. */
const DEFAULT_ASCENT = 0.8;

async function textRuns(id: PdfDocumentId, page: number): Promise<readonly PdfTextRun[]> {
  const record = openDocument(id, page);
  const [content, viewport] = await Promise.all([
    textContentOf(record, page),
    record.doc.getPage(page + 1).then((p) => p.getViewport({ scale: 1 })),
  ]);
  const [va, vb, vc, vd, ve, vf] = viewport.transform as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const runs: PdfTextRun[] = [];
  for (const item of content.items) {
    if (item.str === undefined) continue; // marked content: no text
    const [a, b, c, d, e, f] = (item.transform ?? [1, 0, 0, 1, 0, 0]) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    // The item's text matrix in page (CSS) space, placed as pdf.js's
    // TextLayer places its span: turned by the baseline's angle about the
    // corner an ascent above the origin.
    const ta = va * a + vc * b;
    const tb = vb * a + vd * b;
    const tc = va * c + vc * d;
    const td = vb * c + vd * d;
    const x = va * e + vc * f + ve;
    const y = vb * e + vd * f + vf;
    const fontHeight = Math.hypot(tc, td);
    const style = item.fontName ? content.styles[item.fontName] : undefined;
    const ascent = style?.ascent || (style?.descent ? 1 + style.descent : DEFAULT_ASCENT);
    const vertical = style?.vertical === true;
    const angle = Math.atan2(tb, ta) + (vertical ? Math.PI / 2 : 0);
    const rise = fontHeight * ascent;
    const width = Math.abs((vertical ? item.height : item.width) ?? 0) * Math.hypot(va, vb);
    runs.push({
      text: item.str,
      left: x + rise * Math.sin(angle),
      top: y - rise * Math.cos(angle),
      width,
      height: fontHeight,
      ...(angle ? { angle } : {}),
      ...(item.hasEOL ? { eol: true } : {}),
      edges: characterEdges(item.str, style?.fontFamily ?? "sans-serif", width),
    });
  }
  return runs;
}

let measuring: OffscreenCanvasRenderingContext2D | null = null;

/** A run's character boundaries: each character measured in the font family
 *  pdf.js lays its text layer out in, scaled to the run's width (as the text
 *  layer scales its spans). */
function characterEdges(text: string, fontFamily: string, width: number): number[] {
  const edges = [0];
  if (!text) return edges;
  measuring ??= new OffscreenCanvas(1, 1).getContext("2d");
  if (!measuring) return [];
  measuring.font = `100px ${fontFamily}`;
  let at = 0;
  for (const character of text) {
    at += measuring.measureText(character).width;
    // A surrogate pair is one character and two offsets of the page's text.
    if (character.length === 2) edges.push(at);
    edges.push(at);
  }
  const scale = at > 0 ? width / at : 0;
  return scale ? edges.map((edge) => edge * scale) : [];
}

// ── the raster worker (vendors/pdfjs-raster-worker.ts) ──

/** The most pixels one page is drawn with (64 MB of RGBA); past it the page
 *  is drawn coarser rather than not at all. */
const MAX_RASTER_PIXELS = 16_000_000;

let rasterWorker: OwnedWorker | null = null;
let rasterRequest = 0;
const rasterPending = new Map<
  number,
  { resolve(pixels: CanvasPixels): void; reject(error: Error): void }
>();

/** The worker failed or the host released it: every request in flight fails,
 *  and the next one starts a fresh worker, which has none of the documents. */
function retireRaster(owned: OwnedWorker, failure: Error): void {
  if (rasterWorker !== owned) return;
  rasterWorker = null;
  for (const pending of rasterPending.values()) pending.reject(failure);
  rasterPending.clear();
  for (const record of documents.values()) record.rasterOpen = false;
  void owned.dispose();
}

function raster(): Worker {
  if (rasterWorker) return rasterWorker.worker;
  // The host's worker capability: a browser module worker, Bun's on native.
  const owned = workerHost().createModuleWorker(
    new URL("./pdfjs-raster-worker.ts", import.meta.url),
  );
  const { worker, signal } = owned;
  worker.onmessage = (event: MessageEvent) => {
    const reply = event.data as
      | { id: number; width: number; height: number; data: ArrayBuffer }
      | { id: number; error: string };
    const pending = rasterPending.get(reply.id);
    if (!pending) return;
    rasterPending.delete(reply.id);
    if ("error" in reply) pending.reject(new Error(reply.error));
    else
      pending.resolve({
        width: reply.width,
        height: reply.height,
        data: new Uint8ClampedArray(reply.data),
      });
  };
  worker.onerror = (event) => {
    event.preventDefault();
    retireRaster(owned, new Error(`PDF raster worker failed: ${event.message || "unknown error"}`));
  };
  signal.addEventListener(
    "abort",
    () => {
      retireRaster(owned, new Error("PDF raster worker stopped"));
    },
    { once: true },
  );
  rasterWorker = owned;
  return worker;
}

function rasterize(id: PdfDocumentId, page: number, scale: number): Promise<CanvasPixels> {
  let record: OpenDocument;
  try {
    record = openDocument(id, page);
  } catch (error) {
    return Promise.reject(error as Error);
  }
  return record.doc.getPage(page + 1).then((p) => {
    const size = p.getViewport({ scale: 1 });
    const pixels = size.width * size.height * scale * scale;
    const fitted =
      pixels > MAX_RASTER_PIXELS ? scale * Math.sqrt(MAX_RASTER_PIXELS / pixels) : scale;
    const worker = raster();
    const requestId = ++rasterRequest;
    const first = !record.rasterOpen;
    record.rasterOpen = true;
    return new Promise<CanvasPixels>((resolve, reject) => {
      rasterPending.set(requestId, { resolve, reject });
      worker.postMessage({
        id: requestId,
        type: "render",
        doc: id,
        page,
        scale: fitted,
        ...(first ? { bytes: record.bytes, password: record.password } : {}),
      });
    });
  });
}

/** pdf.js as the browser host's PDF engine. */
export const pdfjsEngine: PdfEngine = { open, rasterize, textRuns };

// ── the page surface ──

let textLayerSheet: CSSStyleSheet | null = null;
const textLayerRoots = new WeakSet<Node>();

/** Adopts the text layer's rules into the root a page surface is mounted in
 *  (a window body's shadow root), once per root. */
function adoptTextLayerCss(host: HTMLElement): void {
  const root = host.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return;
  if (textLayerRoots.has(root)) return;
  textLayerRoots.add(root);
  if (!textLayerSheet) {
    textLayerSheet = new CSSStyleSheet();
    textLayerSheet.replaceSync(TEXT_LAYER_CSS);
  }
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, textLayerSheet];
}

export interface PdfPageSurface {
  update(state: PdfPageState): void;
  dispose(): void;
}

export interface PdfPageSurfaceEvents {
  /** Where the current highlight came out (after a draw or a highlight change). */
  highlight(placement: PdfHighlightPlacement): void;
}

/** A `pdf-page` realized in `host` (its element, sized by layout). */
export function createPdfPageSurface(
  host: HTMLElement,
  initial: PdfPageState,
  events: PdfPageSurfaceEvents,
): PdfPageSurface {
  const doc = host.ownerDocument;
  let state: PdfPageState = PDF_PAGE_DEFAULT;
  let token = 0;
  let task: PdfRenderTask | null = null;
  let layer: HTMLElement | null = null;
  let disposed = false;

  function cancel(): void {
    token++;
    try {
      task?.cancel();
    } catch {
      /* ignore */
    }
    task = null;
    layer = null;
    host.replaceChildren();
  }

  async function draw(): Promise<void> {
    cancel();
    const { document: id, page: index, scale, text } = state;
    const open = id === null ? undefined : documents.get(id);
    if (!open || index < 0 || index >= open.doc.numPages) return;
    const own = token;
    let page: PdfPage;
    try {
      page = await open.doc.getPage(index + 1);
    } catch {
      return;
    }
    if (own !== token) return;
    const vp = page.getViewport({ scale });
    const ratio = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const canvas = doc.createElement("canvas");
    canvas.style.display = "block";
    canvas.width = Math.max(1, Math.floor(vp.width * ratio));
    canvas.height = Math.max(1, Math.floor(vp.height * ratio));
    canvas.style.width = `${String(vp.width)}px`;
    canvas.style.height = `${String(vp.height)}px`;
    const rendering = page.render({
      canvasContext: canvas.getContext("2d", { alpha: false }),
      viewport: vp,
      transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
    });
    task = rendering;
    try {
      await rendering.promise;
    } catch (e) {
      if ((e as { name?: string } | null)?.name !== "RenderingCancelledException")
        console.warn("[pdf] render", index, e);
      return;
    } finally {
      if (task === rendering) task = null;
    }
    if (own !== token) return;
    if (!text) {
      host.replaceChildren(canvas);
      return;
    }

    const textDiv = doc.createElement("div");
    textDiv.className = "textLayer";
    textDiv.style.cssText =
      "position:absolute;inset:0;overflow:clip;line-height:1;transform-origin:0 0;z-index:2;";
    textDiv.style.width = `${String(vp.width)}px`;
    textDiv.style.height = `${String(vp.height)}px`;
    textDiv.style.setProperty("--scale-factor", String(scale));
    textDiv.style.setProperty("--total-scale-factor", String(scale));
    try {
      const content = await textContentOf(open, index);
      if (own !== token) return;
      const { TextLayer } = await pdfjs();
      await new TextLayer({
        textContentSource: content,
        container: textDiv,
        viewport: vp,
      }).render();
    } catch (e) {
      console.warn("[pdf] text layer", index, e);
    }
    if (own !== token) return;
    adoptTextLayerCss(host);
    host.replaceChildren(canvas, textDiv);
    layer = textDiv;
    applyHighlights();
  }

  // Wraps each range of the page's text in a <mark>. The layer's text nodes,
  // in order, spell the page's text (one run per text item, as `pageText`
  // joins them), so a range's offsets locate its nodes; wraps last-to-first
  // so earlier offsets stay valid.
  function applyHighlights(): void {
    if (!layer) return;
    clearMarks(layer);
    const { highlights, current } = state;
    if (!highlights.length) return;
    const nodes = textNodes(layer);
    let currentMark: HTMLElement | null = null;
    for (let r = highlights.length - 1; r >= 0; r--) {
      const mark = wrapRange(nodes, checkedInvariant(highlights[r], "required highlights[r]"));
      if (!mark) continue;
      mark.className = "viewer-hit";
      mark.style.cssText =
        "background-color:rgb(var(--c-accent) / 0.35);color:transparent;border-radius:2px;";
      if (r === current) {
        mark.classList.add("is-current");
        mark.style.backgroundColor = "rgb(var(--c-accent) / 0.65)";
        currentMark = mark;
      }
    }
    if (currentMark) {
      // Undo any transform on the way up (a window's reveal scale): layout
      // pixels, measured against the host's own layout height.
      const pageRect = host.getBoundingClientRect();
      const markRect = currentMark.getBoundingClientRect();
      const k = pageRect.height ? host.offsetHeight / pageRect.height : 1;
      events.highlight({
        top: (markRect.top - pageRect.top) * k,
        height: markRect.height * k,
      });
    }
  }

  function clearMarks(target: HTMLElement): void {
    for (const m of target.querySelectorAll("mark.viewer-hit")) {
      const p = m.parentNode;
      if (!p) throw new Error("PDF text highlight lost its parent");
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      p.removeChild(m);
    }
    target.normalize();
  }

  function textNodes(target: HTMLElement): { node: Text; start: number }[] {
    const walker = doc.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    const nodes: { node: Text; start: number }[] = [];
    let at = 0;
    let n: Node | null;
    while ((n = walker.nextNode())) {
      if (n.nodeValue === null) throw new Error("PDF text node has no value");
      nodes.push({ node: n as Text, start: at });
      at += n.nodeValue.length;
    }
    return nodes;
  }

  function locate(
    nodes: { node: Text; start: number }[],
    pos: number,
  ): { node: Text; offset: number } | null {
    for (const it of nodes) {
      const value = it.node.nodeValue;
      if (value === null) throw new Error("PDF text node has no value");
      if (pos <= it.start + value.length) return { node: it.node, offset: pos - it.start };
    }
    const last = itemAt(nodes, nodes.length - 1);
    if (!last) return null;
    const value = last.node.nodeValue;
    if (value === null) throw new Error("PDF text node has no value");
    return { node: last.node, offset: value.length };
  }

  function wrapRange(
    nodes: { node: Text; start: number }[],
    range: PdfTextRange,
  ): HTMLElement | null {
    const a = locate(nodes, range.start);
    const b = locate(nodes, range.end);
    if (!a || !b) return null;
    const dom = doc.createRange();
    try {
      dom.setStart(a.node, a.offset);
      dom.setEnd(b.node, b.offset);
    } catch {
      return null;
    }
    const mark = doc.createElement("mark");
    try {
      dom.surroundContents(mark);
    } catch {
      try {
        mark.appendChild(dom.extractContents());
        dom.insertNode(mark);
      } catch {
        return null;
      }
    }
    return mark;
  }

  function update(next: PdfPageState): void {
    if (disposed) return;
    const last = state;
    state = next;
    if (
      next.document !== last.document ||
      next.page !== last.page ||
      next.scale !== last.scale ||
      next.text !== last.text
    ) {
      void draw();
      return;
    }
    if (
      next.highlights !== last.highlights ||
      next.current !== last.current ||
      next.reveal !== last.reveal
    )
      applyHighlights();
  }

  update(initial);

  return {
    update,
    dispose() {
      if (disposed) return;
      cancel();
      disposed = true;
    },
  };
}
