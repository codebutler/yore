// PdfView — a continuous-scroll PDF viewer surface. HOST REALM
// (js/platform/dom): pdf.js owns a Web Worker + canvas rendering, so this widget
// realizes an inert scroll Box, builds the page slots + lazy renderer on mount,
// and hands the app an INERT controller (load/setScale/setFit/goToPage + scalar
// getters — numbers and void only; the pdf document, slots, and canvases never
// cross the realm boundary).
//
// Faithful to v1 legacy/apps/viewer: all page slots are created upfront sized
// from each page's intrinsic dimensions, then lazily rendered to a canvas as
// they scroll into view (IntersectionObserver, ~1.5 viewports of prerender),
// with the backing store capped at 2× DPR. The app obtains the PDF bytes through
// pc-os/vfs.readBytes and hands them to load(); it never touches pdf.js. The
// text layer (and thus find / text selection / thumbnails / outline) is an app
// concern layered on top and is not part of this primitive.
import { Box } from "/js/ui/primitives.ts";
import { onCleanup } from "solid";
import { setMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
import type { ElementSpec, StyleObject } from "/js/ui/types.ts";

interface PdfViewport {
  width: number;
  height: number;
}
interface PdfRenderTask {
  promise: Promise<void>;
  cancel(): void;
}
interface PdfPage {
  getViewport(o: { scale: number }): PdfViewport;
  render(o: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport; transform?: number[] }): PdfRenderTask;
  getTextContent(): Promise<unknown>;
}
interface PdfTextLayer {
  render(): Promise<void>;
}
interface PdfTextLayerCtor {
  new (o: { textContentSource: unknown; container: HTMLElement; viewport: PdfViewport }): PdfTextLayer;
}
interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  getOutline(): Promise<unknown>;
  getDestination(id: string): Promise<unknown>;
  getPageIndex(ref: unknown): Promise<number>;
  destroy(): void;
}
interface PdfLoadingTask {
  promise: Promise<PdfDoc>;
  destroy(): void;
}
interface PdfjsModule {
  getDocument(o: { data: Uint8Array; wasmUrl: string; iccUrl: string; standardFontDataUrl: string }): PdfLoadingTask;
  GlobalWorkerOptions: { workerSrc: string };
  TextLayer: PdfTextLayerCtor;
}

/** Fit modes — scale so a page fills the available width, or fits whole. */
export type PdfFitMode = "width" | "page";

/** One inert document-outline (TOC) node — the Contents-panel source. `page` is
 *  the 1-based destination page (null if it couldn't be resolved). */
export interface PdfOutlineNode {
  id: string;
  label: string;
  page: number | null;
  children?: PdfOutlineNode[];
}

/**
 * The inert control handle a realized PdfView yields. Every method returns a
 * number or void, so the pdf.js document + canvases never cross the realm
 * boundary (PdfView is to a PDF surface what BoxHandle is to a box).
 */
export interface PdfViewController {
  /** Load a PDF from raw bytes; resolves to the page count (0 on failure). */
  load(data: Uint8Array): Promise<number>;
  /** Set an explicit zoom scale (clamped 0.25–4) and re-render. */
  setScale(scale: number): void;
  /** Fit-to-width / fit-to-page; recomputed on container resize. */
  setFit(mode: PdfFitMode): void;
  /** Scroll a 1-based page into view. */
  goToPage(page: number): void;
  /** The current effective scale. */
  scale(): number;
  /** Total page count of the loaded document (0 if none). */
  pageCount(): number;
  /** The 1-based page nearest the viewport centre. */
  currentPage(): number;
  /** The plain text of a 1-based page — the find-in-document source ("" if
   *  unavailable). A plain inert string; pdf.js stays host-side. */
  pageText(page: number): Promise<string>;
  /** Render a 1-based page small (default 116px wide) to a PNG data: URL — the
   *  thumbnail-panel source. An inert string; the canvas stays host-side. */
  renderThumbnail(page: number, width?: number): Promise<string>;
  /** The document outline (TOC) as inert nodes with resolved 1-based pages — the
   *  Contents-panel source. [] when the PDF has no outline. */
  outline(): Promise<PdfOutlineNode[]>;
  /** Wrap every (case-insensitive) match of `query` in the rendered text layers
   *  in a highlight <mark>; pages rendered later are highlighted on render. */
  highlight(query: string): void;
  /** Remove all find highlights. */
  clearHighlight(): void;
}

export interface PdfViewProps {
  /** Fires with the page count once a document finishes loading. */
  onLoad?: (pageCount: number) => void;
  /** Fires with the 1-based current page as the user scrolls. */
  onPageChange?: (page: number) => void;
  /** Fires with the effective scale whenever it changes (zoom, fit, resize). */
  onScaleChange?: (scale: number) => void;
  /** Fires when a load fails, with a human-readable message. */
  onError?: (message: string) => void;
  /** Render a selectable text layer over each page (enables select-to-copy +
   *  the find substrate). Off by default so canvas-only consumers stay light. */
  textLayer?: boolean;
  controllerRef?: (c: PdfViewController) => void;
  style?: StyleObject;
}

const MAX_DPR = 2;
const RENDER_MARGIN = "150% 0px";
const THUMB_WIDTH = 116; // v1 viewer THUMB_WIDTH — page thumbnails render at this CSS width
// Match v1 viewer-util.js MIN_SCALE/MAX_SCALE so the full zoom range (incl. the
// ZOOM_STEPS 6× stop + the 0.1 floor) is reachable — not a narrowed [0.25,4].
const MIN_SCALE = 0.1;
const MAX_SCALE = 10;
const FIT_PAD = 24;
const REFIT_DEBOUNCE_MS = 120;

// The vendored bundle + its lazily-fetched worker/decoders/fonts/ICC sit under
// vendor/pdfjs/; resolve them off this module's URL so paths work under any base.
const VENDOR = new URL("../../../../../vendor/pdfjs/", import.meta.url);
const ASSET_URLS = {
  wasmUrl: new URL("wasm/", VENDOR).href,
  iccUrl: new URL("iccs/", VENDOR).href,
  standardFontDataUrl: new URL("standard_fonts/", VENDOR).href,
};

// pdf.js 5.x calls Map.prototype.getOrInsertComputed (the TC39 "upsert"
// proposal) on its render-intent cache with no bundled fallback; shim it for
// engines that predate the method (v1 pdf-engine does the same). Under SES the
// primordials are frozen, so defineProperty can throw — in that case the engine
// must already provide the method natively, so the catch is benign.
function installMapUpsertShim(): void {
  const proto: { getOrInsertComputed?: unknown } = Map.prototype;
  if (typeof proto.getOrInsertComputed === "function") return;
  try {
    Object.defineProperty(Map.prototype, "getOrInsertComputed", {
      value(this: Map<unknown, unknown>, key: unknown, compute: (k: unknown) => unknown): unknown {
        if (this.has(key)) return this.get(key);
        const value = compute(key);
        this.set(key, value);
        return value;
      },
      writable: true,
      configurable: true,
    });
  } catch {
    /* primordials frozen by SES lockdown; rely on the engine's native method */
  }
}

let pdfjsPromise: Promise<PdfjsModule> | null = null;
function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = (async (): Promise<PdfjsModule> => {
      // Document-relative (off VENDOR/import.meta.url) so it resolves under any
      // deploy base — never a `/`-absolute specifier.
      const m: PdfjsModule = await import(new URL("pdfjs.mjs", VENDOR).href);
      m.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.mjs", VENDOR).href;
      installMapUpsertShim();
      return m;
    })();
  }
  return pdfjsPromise;
}

const HOST_STYLE: StyleObject = {
  width: "100%",
  height: "100%",
  boxSizing: "border-box",
  position: "relative",
  overflow: "auto",
  background: "rgb(var(--c-fg) / 0.1)",
};

// pdf.js TextLayer generates positioned <span>s we don't control as spec nodes,
// so they can't be emotion-styled — they need the standard pdf.js text-layer
// stylesheet (ported from v1 legacy/apps/viewer/style.css:184-218, scoped to
// .pdfview-textlayer). The spans are color:transparent (selectable but invisible
// over the canvas). Adopted into each window's SHADOW ROOT (a document-level
// sheet can't cross the boundary).
const TEXTLAYER_CSS = `
.pdfview-textlayer { position: absolute; inset: 0; overflow: clip; opacity: 1; line-height: 1; text-size-adjust: none; forced-color-adjust: none; transform-origin: 0 0; z-index: 2; --total-scale-factor: 1; --min-font-size: 1; --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size)); --min-font-size-inv: calc(1 / var(--min-font-size)); }
.pdfview-textlayer :is(span, br) { color: transparent; position: absolute; white-space: pre; cursor: var(--cursor-text); transform-origin: 0 0; }
.pdfview-textlayer > :not(.markedContent), .pdfview-textlayer .markedContent span:not(.markedContent) { z-index: 1; --font-height: 0; font-size: calc(var(--text-scale-factor) * var(--font-height)); --scale-x: 1; --rotate: 0deg; transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv)); }
.pdfview-textlayer .markedContent { display: contents; }
.pdfview-textlayer ::selection { background: rgb(var(--c-accent) / 0.3); }
.pdfview-textlayer mark.pdfview-hit { background-color: rgb(var(--c-accent) / 0.35); color: transparent; border-radius: 2px; }
.pdfview-textlayer mark.pdfview-hit.pdfview-hit-current { background-color: rgb(var(--c-accent) / 0.65); }
`;
let textLayerSheet: CSSStyleSheet | null = null;
function adoptTextLayerStyles(root: Node): void {
  if (!(root instanceof ShadowRoot) && !(root instanceof Document)) return;
  if (!textLayerSheet) {
    textLayerSheet = new CSSStyleSheet();
    textLayerSheet.replaceSync(TEXTLAYER_CSS);
  }
  if (!root.adoptedStyleSheets.includes(textLayerSheet)) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, textLayerSheet];
  }
}

export function PdfView(props: PdfViewProps = {}): ElementSpec {
  let cleanup: (() => void) | null = null;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    cleanup?.();
    cleanup = null;
  });

  const host = <Box data-pdf-view="" style={{ ...HOST_STYLE, ...props.style }} />;

  setMountHook(host, (el: HTMLElement) => {
    if (disposed) return;
    const built = buildPdfView(el, props);
    cleanup = built.destroy;
    props.controllerRef?.(built.controller);
  });

  return host;
}

// Build the scroll structure + lazy renderer, and assemble the inert controller.
// Everything here is host-realm; only the frozen controller (numbers/void) is
// handed back out.
function buildPdfView(
  scroll: HTMLElement,
  props: PdfViewProps,
): { controller: PdfViewController; destroy: () => void } {
  const doc = scroll.ownerDocument;
  const win = doc.defaultView;
  const dpr = (): number => Math.min(MAX_DPR, win?.devicePixelRatio ?? 1);

  const pages = doc.createElement("div");
  Object.assign(pages.style, {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "14px",
    padding: "16px",
    minHeight: "100%",
    boxSizing: "border-box",
  });
  scroll.appendChild(pages);

  let destroyed = false;
  let pdfjsMod: PdfjsModule | null = null;
  const textContentCache = new Map<number, unknown>();
  let highlightQuery = ""; // active find query; rendered text layers wrap its matches in <mark>
  let pdf: PdfDoc | null = null;
  let loadingTask: PdfLoadingTask | null = null;
  let numPages = 0;
  let baseDims: { w: number; h: number }[] = [];
  let slots: HTMLDivElement[] = [];
  let scale = 1;
  let fitMode: PdfFitMode | null = "width";
  let current = 1;
  let renderToken = 0;
  let loadSeq = 0;
  let scrollRaf = 0;
  const renderTasks = new Map<number, PdfRenderTask>();
  const renderPromises = new Map<number, Promise<void>>();
  let pageObserver: IntersectionObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;

  function teardownDoc(): void {
    renderToken++;
    for (const t of renderTasks.values()) {
      try { t.cancel(); } catch { /* already settled */ }
    }
    renderTasks.clear();
    renderPromises.clear();
    textContentCache.clear();
    pageObserver?.disconnect();
    pageObserver = null;
    pages.replaceChildren();
    slots = [];
    if (pdf) {
      try { pdf.destroy(); } catch { /* best effort */ }
      pdf = null;
    }
  }

  async function computeBaseDims(d: PdfDoc): Promise<{ w: number; h: number }[]> {
    const dims: { w: number; h: number }[] = [];
    for (let i = 0; i < d.numPages; i++) {
      const page = await d.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      dims.push({ w: vp.width, h: vp.height });
    }
    return dims;
  }

  function sizeSlot(slot: HTMLDivElement, i: number): void {
    const d = baseDims[i];
    if (!d) return;
    slot.style.width = `${Math.round(d.w * scale)}px`;
    slot.style.height = `${Math.round(d.h * scale)}px`;
  }

  function ensureRendered(idx: number): Promise<void> {
    const slot = slots[idx];
    if (!slot || slot.dataset["state"] === "rendered") return Promise.resolve();
    const inflight = renderPromises.get(idx);
    if (inflight) return inflight;
    const p = renderPage(idx).finally(() => renderPromises.delete(idx));
    renderPromises.set(idx, p);
    return p;
  }

  async function renderPage(idx: number): Promise<void> {
    const slot = slots[idx];
    if (!pdf || !slot || slot.dataset["state"] === "rendered" || slot.dataset["state"] === "rendering") return;
    const token = renderToken;
    slot.dataset["state"] = "rendering";
    let page: PdfPage;
    try {
      page = await pdf.getPage(idx + 1);
    } catch {
      slot.dataset["state"] = "";
      return;
    }
    if (token !== renderToken) { slot.dataset["state"] = ""; return; }

    const vp = page.getViewport({ scale });
    const ratio = dpr();
    const canvas = doc.createElement("canvas");
    canvas.style.display = "block";
    canvas.width = Math.max(1, Math.floor(vp.width * ratio));
    canvas.height = Math.max(1, Math.floor(vp.height * ratio));
    canvas.style.width = `${vp.width}px`;
    canvas.style.height = `${vp.height}px`;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) { slot.dataset["state"] = ""; return; }
    const task = page.render({
      canvasContext: ctx,
      viewport: vp,
      transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
    });
    renderTasks.set(idx, task);
    try {
      await task.promise;
    } catch (e) {
      renderTasks.delete(idx);
      slot.dataset["state"] = "";
      // A cancelled render (scale/doc change) is expected; surface anything else
      // (v1 index.js:421 logs non-cancellation render errors).
      if (e instanceof Error && e.name !== "RenderingCancelledException") console.warn("[viewer] render", idx, e);
      return;
    }
    renderTasks.delete(idx);
    if (token !== renderToken) { slot.dataset["state"] = ""; return; }

    // Optional selectable text layer over the canvas (v1 index.js:430-453): a
    // div of transparent positioned spans pdf.js lays out from the page's text
    // content. Failure is non-fatal — the canvas still shows.
    let textDiv: HTMLDivElement | null = null;
    if (props.textLayer && pdfjsMod) {
      adoptTextLayerStyles(scroll.getRootNode()); // idempotent; el is attached by render time
      textDiv = doc.createElement("div");
      textDiv.className = "pdfview-textlayer";
      textDiv.style.width = `${vp.width}px`;
      textDiv.style.height = `${vp.height}px`;
      textDiv.style.setProperty("--scale-factor", String(scale));
      textDiv.style.setProperty("--total-scale-factor", String(scale));
      try {
        const tc = await getTextContentCached(idx, page);
        if (token !== renderToken) { slot.dataset["state"] = ""; return; }
        await new pdfjsMod.TextLayer({ textContentSource: tc, container: textDiv, viewport: vp }).render();
      } catch (e) {
        if (e instanceof Error && e.name !== "RenderingCancelledException") console.warn("[viewer] textlayer", idx, e);
        textDiv = null;
      }
      if (token !== renderToken) { slot.dataset["state"] = ""; return; }
    }

    slot.replaceChildren(...(textDiv ? [canvas, textDiv] : [canvas]));
    slot.dataset["state"] = "rendered";
    if (textDiv && highlightQuery) applyHighlightsToSlot(slot); // a lazily-rendered page joins the active find
  }

  async function getTextContentCached(idx: number, page: PdfPage): Promise<unknown> {
    const cached = textContentCache.get(idx);
    if (cached !== undefined) return cached;
    const tc = await page.getTextContent();
    textContentCache.set(idx, tc);
    return tc;
  }

  // The plain text of a 1-based page, concatenated from the text-content items —
  // the find-in-document source (v1 index.js:489-495). Returns "" if unavailable;
  // a plain inert string crosses the realm boundary.
  async function pageText(page1: number): Promise<string> {
    if (!pdf) return "";
    const idx = Math.max(1, Math.min(numPages, Math.floor(page1))) - 1;
    let p: PdfPage;
    try {
      p = await pdf.getPage(idx + 1);
    } catch {
      return "";
    }
    const tc = await getTextContentCached(idx, p);
    if (typeof tc !== "object" || tc === null || !("items" in tc)) return "";
    const items = tc.items;
    if (!Array.isArray(items)) return "";
    let out = "";
    for (const it of items) {
      if (it && typeof it === "object" && "str" in it && typeof it.str === "string") out += it.str;
    }
    return out;
  }

  // Render a 1-based page small to an offscreen canvas → PNG data: URL (v1
  // index.js:665-695 renderThumb). Returns a plain inert string; the canvas
  // never crosses the realm boundary.
  async function renderThumbnail(page1: number, width = THUMB_WIDTH): Promise<string> {
    if (!pdf) return "";
    const idx = Math.max(1, Math.min(numPages, Math.floor(page1))) - 1;
    let p: PdfPage;
    try {
      p = await pdf.getPage(idx + 1);
    } catch {
      return "";
    }
    const base = baseDims[idx];
    const s = width / (base ? base.w : 612);
    const vp = p.getViewport({ scale: s });
    const ratio = dpr();
    const canvas = doc.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(vp.width * ratio));
    canvas.height = Math.max(1, Math.floor(vp.height * ratio));
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return "";
    try {
      await p.render({
        canvasContext: ctx,
        viewport: vp,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      }).promise;
    } catch {
      return "";
    }
    return canvas.toDataURL("image/png");
  }

  // The document outline (TOC) as inert nodes with resolved 1-based page numbers
  // (v1 index.js:706-749 buildOutline + resolveDest). [] when the PDF has none.
  async function outline(): Promise<PdfOutlineNode[]> {
    if (!pdf) return [];
    const d = pdf;
    let raw: unknown;
    try {
      raw = await d.getOutline();
    } catch {
      return [];
    }
    if (!Array.isArray(raw)) return [];
    let nextId = 0;
    const resolveDest = async (dest: unknown): Promise<number | null> => {
      if (dest === null || dest === undefined) return null;
      try {
        const explicit = typeof dest === "string" ? await d.getDestination(dest) : dest;
        if (!Array.isArray(explicit) || explicit[0] === null || explicit[0] === undefined) return null;
        const idx = await d.getPageIndex(explicit[0]);
        return typeof idx === "number" ? idx : null;
      } catch {
        return null;
      }
    };
    const build = async (items: unknown[]): Promise<PdfOutlineNode[]> => {
      const out: PdfOutlineNode[] = [];
      for (const it of items) {
        if (!it || typeof it !== "object") continue;
        const label = "title" in it && typeof it.title === "string" ? it.title : "Untitled";
        const dest = "dest" in it ? it.dest : null;
        const pageIdx = await resolveDest(dest);
        const node: PdfOutlineNode = { id: `o${nextId++}`, label, page: pageIdx === null ? null : pageIdx + 1 };
        if ("items" in it && Array.isArray(it.items) && it.items.length) node.children = await build(it.items);
        out.push(node);
      }
      return out;
    };
    return build(raw);
  }

  // ── find highlights (v1 index.js:851-935) ────────────────────────────────────
  // Wrap each query occurrence in a rendered text layer in a <mark.pdfview-hit>.
  // Walks the layer's text nodes so it works however pdf.js split the spans, and
  // wraps last-to-first so earlier offsets stay valid. All host DOM (the marks
  // live in the text layer, never crossing the realm boundary).
  function clearMarks(layer: Element): void {
    for (const m of layer.querySelectorAll("mark.pdfview-hit")) {
      const parent = m.parentNode;
      if (!parent) continue;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      parent.removeChild(m);
    }
    layer.normalize();
  }
  function locate(nodes: { node: Node; start: number }[], pos: number): { node: Node; offset: number } | null {
    for (const it of nodes) {
      const len = (it.node.nodeValue ?? "").length;
      if (pos <= it.start + len) return { node: it.node, offset: pos - it.start };
    }
    const last = nodes[nodes.length - 1];
    return last ? { node: last.node, offset: (last.node.nodeValue ?? "").length } : null;
  }
  function wrapRange(nodes: { node: Node; start: number }[], s: number, e: number): void {
    const a = locate(nodes, s);
    const b = locate(nodes, e);
    if (!a || !b) return;
    const range = doc.createRange();
    try {
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
    } catch {
      return;
    }
    const mark = doc.createElement("mark");
    mark.className = "pdfview-hit";
    try {
      range.surroundContents(mark);
    } catch {
      try {
        mark.appendChild(range.extractContents());
        range.insertNode(mark);
      } catch {
        /* unsplittable range — skip this occurrence */
      }
    }
  }
  function applyHighlightsToSlot(slot: HTMLDivElement): void {
    const layer = slot.querySelector(".pdfview-textlayer");
    if (!layer) return;
    clearMarks(layer);
    if (!highlightQuery) return;
    const walker = doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    const nodes: { node: Node; start: number }[] = [];
    let full = "";
    let n = walker.nextNode();
    while (n) {
      nodes.push({ node: n, start: full.length });
      full += n.nodeValue ?? "";
      n = walker.nextNode();
    }
    const hay = full.toLowerCase();
    const needle = highlightQuery.toLowerCase();
    const offs: number[] = [];
    let i = hay.indexOf(needle);
    while (i !== -1) {
      offs.push(i);
      i = hay.indexOf(needle, i + needle.length);
    }
    for (let r = offs.length - 1; r >= 0; r--) wrapRange(nodes, offs[r], offs[r] + needle.length);
  }
  function applyHighlightsAll(): void {
    for (const slot of slots) {
      if (slot.dataset["state"] === "rendered") applyHighlightsToSlot(slot);
    }
  }

  function renderVisible(): void {
    const root = scroll.getBoundingClientRect();
    const margin = root.height;
    for (const slot of slots) {
      const r = slot.getBoundingClientRect();
      if (r.bottom >= root.top - margin && r.top <= root.bottom + margin) {
        void ensureRendered(Number(slot.dataset["index"]));
      }
    }
  }

  function computeFitScale(mode: PdfFitMode): number {
    const base = baseDims[current - 1] ?? baseDims[0] ?? { w: 612, h: 792 };
    const availW = scroll.clientWidth - FIT_PAD;
    let s = availW / base.w;
    if (mode === "page") {
      const availH = scroll.clientHeight - FIT_PAD;
      s = Math.min(s, availH / base.h);
    }
    return s;
  }

  function applyScale(): void {
    if (!pdf) return;
    if (fitMode) scale = clampScale(computeFitScale(fitMode));
    renderToken++;
    for (const t of renderTasks.values()) {
      try { t.cancel(); } catch { /* already settled */ }
    }
    renderTasks.clear();
    renderPromises.clear();
    for (const slot of slots) {
      slot.replaceChildren();
      slot.dataset["state"] = "";
    }
    for (let i = 0; i < slots.length; i++) sizeSlot(slots[i], i);
    renderVisible();
    props.onScaleChange?.(scale);
  }

  function clampScale(s: number): number {
    return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
  }

  // Unconditional (v1 index.js:582-589): the guard lives in updateCurrentPage /
  // the controller, so re-navigating to the current page still fires onPageChange
  // and refreshes the page field.
  function setCurrentPage(idx1: number): void {
    current = Math.max(1, Math.min(numPages, idx1));
    props.onPageChange?.(current);
  }

  function updateCurrentPage(): void {
    if (!slots.length) return;
    const root = scroll.getBoundingClientRect();
    const mid = root.top + root.height / 2;
    let best = current - 1;
    let bestD = Infinity;
    for (let i = 0; i < slots.length; i++) {
      const r = slots[i].getBoundingClientRect();
      const c = r.top + r.height / 2;
      const d = Math.abs(c - mid);
      if (d < bestD) { bestD = d; best = i; }
      if (r.top > root.bottom) break;
    }
    if (best + 1 !== current) setCurrentPage(best + 1); // v1 index.js:624 guard
  }

  const onScroll = (): void => {
    if (scrollRaf) return;
    scrollRaf = (win ?? globalThis).requestAnimationFrame(() => {
      scrollRaf = 0;
      updateCurrentPage();
    });
  };
  scroll.addEventListener("scroll", onScroll, { passive: true });

  // Re-fit on container resize, debounced 120ms (v1 index.js:543-545 scheduleFit)
  // so a drag-resize doesn't re-render every page on every intermediate width.
  let refitTimer = 0;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      if (refitTimer) (win ?? globalThis).clearTimeout(refitTimer);
      refitTimer = (win ?? globalThis).setTimeout(() => {
        refitTimer = 0;
        if (fitMode && pdf) applyScale();
      }, REFIT_DEBOUNCE_MS);
    });
    resizeObserver.observe(scroll);
  }

  async function load(data: Uint8Array): Promise<number> {
    const seq = ++loadSeq;
    try {
      const pdfjs = await loadPdfjs();
      pdfjsMod = pdfjs;
      if (seq !== loadSeq || destroyed) return 0;
      try { loadingTask?.destroy(); } catch { /* best effort */ }
      loadingTask = pdfjs.getDocument({ data, ...ASSET_URLS });
      const loaded = await loadingTask.promise;
      if (seq !== loadSeq || destroyed) {
        try { loaded.destroy(); } catch { /* best effort */ }
        return 0;
      }
      teardownDoc();
      pdf = loaded;
      numPages = loaded.numPages;
      baseDims = await computeBaseDims(loaded);
      if (seq !== loadSeq || destroyed) return 0;
      current = 1;

      pageObserver = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (e.isIntersecting && e.target instanceof HTMLElement) {
              void ensureRendered(Number(e.target.dataset["index"]));
            }
          }
        },
        { root: scroll, rootMargin: RENDER_MARGIN },
      );
      for (let i = 0; i < numPages; i++) {
        const slot = doc.createElement("div");
        Object.assign(slot.style, {
          position: "relative",
          background: "#fff",
          boxShadow: "0 2px 8px rgb(0 0 0 / 0.35)",
          flex: "0 0 auto",
        });
        slot.dataset["index"] = String(i);
        slot.dataset["state"] = "";
        pages.appendChild(slot);
        slots.push(slot);
      }
      applyScale();
      scroll.scrollTop = 0;
      slots.forEach((s) => pageObserver?.observe(s));
      props.onLoad?.(numPages);
      props.onPageChange?.(1);
      return numPages;
    } catch (err) {
      if (seq === loadSeq) props.onError?.(err instanceof Error ? err.message : String(err));
      return 0;
    }
  }

  const controller: PdfViewController = Object.freeze({
    load,
    setScale: (s: number) => {
      fitMode = null;
      scale = clampScale(s);
      applyScale();
    },
    setFit: (mode: PdfFitMode) => {
      fitMode = mode;
      applyScale();
    },
    goToPage: (page: number) => {
      const idx = Math.max(1, Math.min(numPages, Math.floor(page))) - 1;
      const slot = slots[idx];
      if (!slot) return;
      slot.scrollIntoView({ behavior: "smooth", block: "start" }); // v1 goToPage smooth default
      setCurrentPage(idx + 1);
    },
    scale: () => scale,
    pageCount: () => numPages,
    currentPage: () => current,
    pageText,
    renderThumbnail,
    outline,
    highlight: (query: string) => {
      highlightQuery = query.trim();
      applyHighlightsAll();
    },
    clearHighlight: () => {
      highlightQuery = "";
      applyHighlightsAll();
    },
  });

  const destroy = (): void => {
    destroyed = true;
    scroll.removeEventListener("scroll", onScroll);
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (refitTimer) { (win ?? globalThis).clearTimeout(refitTimer); refitTimer = 0; }
    teardownDoc();
    try { loadingTask?.destroy(); } catch { /* best effort */ }
    loadingTask = null;
  };

  return { controller, destroy };
}
