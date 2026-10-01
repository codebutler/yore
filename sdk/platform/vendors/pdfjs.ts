// sdk/platform/vendors/pdfjs.ts — the realization of PdfPages and
// PdfThumbnails (sdk/gui) over pdf.js. The widgets hand down closed values
// (pdf-viewer-contract.ts: a document's bytes, a zoom, a find query,
// navigation requests) and get events back (the document's shape, the page
// in view, the zoom in effect, what Find found). Everything pdf.js is here:
// loading a document in its worker, the IntersectionObserver-driven lazy
// render of pages and thumbnails, text layers, fitting to the view, the
// current page from the scroll position, the search over page text and its
// highlight walk.
//
// Why pdf.js gets real DOM rather than the GUI `Canvas`: (1)
// `TextLayer.render()` builds its own live `<span>` tree straight into a
// container, styled by rules only pdf.js's stylesheet defines; (2)
// `page.render()` wants a genuine on-DOM `CanvasRenderingContext2D`, not the
// transferred one `Canvas` hands out; (3) the highlight walk is
// `Range`/`TreeWalker`.
//
// ORDERING CONTRACT (preserve exactly): a document load builds ALL page slots
// and a fresh `IntersectionObserver` up front, but does not observe yet; it
// sizes the slots and renders the synchronously visible range first, THEN
// observes — so the observer's initial (already-intersecting) callback never
// races the first paint.

import { findMatches, snippet } from "../../std/occurrences.ts";
import {
  PDF_THUMB_WIDTH,
  PDF_PAGES_DEFAULT,
  type PdfFindMatch,
  type PdfFit,
  type PdfOutlineEntry,
  type PdfPagesAction,
  type PdfPagesState,
  type PdfViewerEvents,
} from "../renderer/pdf-viewer-contract.ts";

const THUMB_WIDTH = PDF_THUMB_WIDTH;
// Prerender pages within ~1.5 viewports of the scroll container.
const RENDER_MARGIN = "150% 0px";
const THUMB_MARGIN = "200% 0px";
const MAX_DPR = 2; // cap canvas backing scale to bound memory
const MIN_SCALE = 0.1;
const MAX_SCALE = 10;

// pdf.js's TextLayer.render() positions each span with INLINE styles that
// only make sense combined with pdf.js's own base rules (per-span
// `--font-height`/`--scale-x`/`--rotate` custom props, consumed by a
// `calc()`/`transform` rule on the PARENT selector) — this is the toolkit's
// one sanctioned "third party's own injected DOM the toolkit doesn't own"
// case (CodeMirror's `.cm-editor` is the other). Adapted verbatim from
// pdf.js's web/pdf_viewer.css. Injected once per viewer, scoped to the
// window's shadow root alongside the pages it styles.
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
}
interface PdfRenderTask {
  promise: Promise<void>;
  cancel(): void;
}
interface PdfTextContent {
  items: Array<{ str?: string }>;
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

// The TC39 "upsert" proposal method isn't in our configured lib target yet.
declare global {
  interface Map<K, V> {
    getOrInsertComputed(key: K, callback: (key: K) => V): V;
  }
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
    // pdf.js 5.x calls Map.prototype.getOrInsertComputed (the TC39 "upsert"
    // proposal) on its render-intent cache, with no fallback; only very
    // recent engines ship it, so a spec-minimal shim keeps older ones
    // rendering.
    if (typeof Map.prototype.getOrInsertComputed !== "function") {
      Object.defineProperty(Map.prototype, "getOrInsertComputed", {
        value(key: unknown, callback: (key: unknown) => unknown) {
          if (this.has(key)) return this.get(key);
          const value = callback(key);
          this.set(key, value);
          return value;
        },
        writable: true,
        configurable: true,
      });
    }
    const module = (await import("../../../vendor/pdfjs/pdfjs.mjs")) as unknown as PdfjsModule;
    module.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.mjs", VENDOR).href;
    return module;
  })();
  return pdfjsModule;
}

export interface PdfViewer {
  /** Applies a new PdfPages state. */
  update(state: PdfPagesState): void;
  command(action: PdfPagesAction): void;
  /** Shows thumbnails in `host` (null: none). */
  attachThumbnails(host: HTMLElement | null): void;
  dispose(): void;
}

interface Match {
  readonly page: number;
  /** Which occurrence on its page (the highlight walk counts the same way). */
  readonly occ: number;
  readonly found: PdfFindMatch;
}

function clampScale(scale: number): number {
  if (Number.isNaN(scale)) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** A PdfPages realized in `scroll` (its element, the scroll container). */
export function createPdfViewer(
  scroll: HTMLElement,
  initial: PdfPagesState,
  events: PdfViewerEvents,
): PdfViewer {
  const doc = scroll.ownerDocument;

  const styleEl = doc.createElement("style");
  styleEl.textContent = TEXT_LAYER_CSS;
  scroll.getRootNode().appendChild(styleEl);

  const pages = doc.createElement("div");
  pages.style.cssText =
    "display:flex;flex-direction:column;align-items:center;gap:14px;padding:16px;min-height:100%;box-sizing:border-box;";
  scroll.appendChild(pages);

  // What has been applied: the requests in it are done.
  let applied: PdfPagesState = { ...PDF_PAGES_DEFAULT };
  let pdf: PdfDoc | null = null;
  let ready = false;
  let numPages = 0;
  let baseDims: { w: number; h: number }[] = [];
  let fit: PdfFit | null = initial.fit;
  let scale = clampScale(initial.scale);
  let currentPage = 0;
  let renderToken = 0;
  let loadSeq = 0;
  let searchSeq = 0;
  let scrollRaf = 0;
  let resizeTimer = 0;
  let disposed = false;
  let password: { update: (pw: string) => void; task: PdfLoadTask; seq: number } | null = null;
  /** A navigation that arrived before its document was ready. */
  let pendingNavigation: PdfPagesState["navigation"] = null;
  const renderTasks = new Map<number, PdfRenderTask>();
  const renderPromises = new Map<number, Promise<void>>();
  const textContentCache = new Map<number, PdfTextContent>();
  const pageTextCache = new Map<number, string>();
  let search: { query: string; matches: Match[]; current: number } = {
    query: "",
    matches: [],
    current: -1,
  };

  let slots: HTMLElement[] = [];
  let pageObserver: IntersectionObserver | null = null;
  let thumbsHost: HTMLElement | null = null;
  let thumbSlots: HTMLButtonElement[] = [];
  let thumbObserver: IntersectionObserver | null = null;

  const dpr = () => Math.min(MAX_DPR, window.devicePixelRatio || 1);

  // ── open / close ──

  async function open(bytes: Uint8Array): Promise<void> {
    const seq = ++loadSeq;
    teardownDoc();
    let task: PdfLoadTask | null = null;
    try {
      const { getDocument } = await pdfjs();
      if (seq !== loadSeq || disposed) return;
      // pdf.js transfers what it is given to its worker; the widget keeps
      // its bytes (a remount reopens them).
      task = getDocument({ data: bytes.slice(), ...ASSET_URLS });
      const own = task;
      task.onPassword = (update, reason) => {
        if (seq !== loadSeq) return;
        password = { update, task: own, seq };
        events.password({ retry: reason === 2 });
      };
      const loaded = await task.promise;
      if (seq !== loadSeq || disposed) {
        destroyQuietly(loaded);
        return;
      }
      await buildDocument(loaded, seq);
    } catch (err) {
      if (seq !== loadSeq || disposed) return;
      console.warn("[pdf] open failed", err);
      const message = (err as { message?: string } | null)?.message ?? "";
      events.loadError({ reason: "invalid", message });
    }
  }

  function destroyQuietly(target: { destroy(): void } | null): void {
    try {
      target?.destroy();
    } catch {
      /* ignore */
    }
  }

  async function buildDocument(loaded: PdfDoc, seq: number): Promise<void> {
    pdf = loaded;
    numPages = loaded.numPages;
    baseDims = await computeBaseDims(loaded);
    const outline = await buildOutline(loaded);
    if (seq !== loadSeq || disposed) return;
    currentPage = 0;

    buildPageSlots();
    buildThumbs();

    ready = true;
    applyScale(); // sizes slots, renders the visible range
    scroll.scrollTop = 0;
    // The document first, so the page in view arrives with its page count.
    events.load({ pages: numPages, outline });
    setCurrentPage(0, true);
    for (const s of slots) pageObserver!.observe(s);
    if (applied.find) void runSearch(applied.find);
    if (pendingNavigation) {
      goToPage(pendingNavigation.page, pendingNavigation.smooth);
      pendingNavigation = null;
    }
  }

  async function computeBaseDims(loaded: PdfDoc): Promise<{ w: number; h: number }[]> {
    const dims: { w: number; h: number }[] = [];
    for (let i = 0; i < loaded.numPages; i++) {
      const page = await loaded.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      dims.push({ w: vp.width, h: vp.height });
    }
    return dims;
  }

  function teardownDoc(): void {
    renderToken++;
    for (const t of renderTasks.values()) {
      try {
        t.cancel();
      } catch {
        /* ignore */
      }
    }
    renderTasks.clear();
    renderPromises.clear();
    pageObserver?.disconnect();
    pageObserver = null;
    thumbObserver?.disconnect();
    thumbObserver = null;
    pages.replaceChildren();
    slots = [];
    thumbsHost?.replaceChildren();
    thumbSlots = [];
    textContentCache.clear();
    pageTextCache.clear();
    if (password) {
      destroyQuietly(password.task);
      password = null;
    }
    destroyQuietly(pdf);
    pdf = null;
    ready = false;
    numPages = 0;
    baseDims = [];
    search = { query: search.query, matches: [], current: -1 };
  }

  // ── outline ──

  async function buildOutline(loaded: PdfDoc): Promise<PdfOutlineEntry[]> {
    let outline: PdfOutlineItem[] | null = null;
    try {
      outline = await loaded.getOutline();
    } catch {
      /* no outline */
    }
    if (!outline?.length) return [];
    const toEntries = (items: PdfOutlineItem[]): Promise<PdfOutlineEntry[]> =>
      Promise.all(
        items.map(async (item) => ({
          title: item.title || "Untitled",
          page: await resolveDest(loaded, item.dest),
          children: item.items?.length ? await toEntries(item.items) : [],
        })),
      );
    return toEntries(outline);
  }

  async function resolveDest(loaded: PdfDoc, dest: unknown): Promise<number | null> {
    if (!dest) return null;
    try {
      const explicit = typeof dest === "string" ? await loaded.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || !explicit[0]) return null;
      return await loaded.getPageIndex(explicit[0]);
    } catch {
      return null;
    }
  }

  // ── page slots ──

  function buildPageSlots(): void {
    pages.replaceChildren();
    slots = [];
    pageObserver?.disconnect();
    pageObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting)
            void ensureRendered(Number((e.target as HTMLElement).dataset.index));
        }
      },
      { root: scroll, rootMargin: RENDER_MARGIN },
    );
    for (let i = 0; i < numPages; i++) {
      const slot = doc.createElement("div");
      // background:#fff + black drop shadow are deliberate — the print-paper
      // look, identical in dark mode — NOT theme tokens.
      slot.style.cssText =
        "position:relative;background:#fff;box-shadow:0 2px 8px rgb(0 0 0 / 0.35);flex:0 0 auto;";
      slot.dataset.index = String(i);
      slot.dataset.state = "";
      pages.appendChild(slot);
      slots.push(slot);
    }
  }

  function slotState(idx: number): string {
    return slots[idx]?.dataset.state ?? "";
  }
  function setSlotState(idx: number, state: string): void {
    const s = slots[idx];
    if (s) s.dataset.state = state;
  }

  function forEachVisibleSlot(cb: (idx: number) => void): void {
    const root = scroll.getBoundingClientRect();
    const margin = root.height;
    for (const slot of slots) {
      const r = slot.getBoundingClientRect();
      if (r.bottom >= root.top - margin && r.top <= root.bottom + margin) {
        cb(Number(slot.dataset.index));
      }
    }
  }

  function nearestSlotToCenter(): number | null {
    if (!slots.length) return null;
    const root = scroll.getBoundingClientRect();
    const mid = root.top + root.height / 2;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < slots.length; i++) {
      const r = slots[i]!.getBoundingClientRect();
      const d = Math.abs(r.top + r.height / 2 - mid);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
      if (r.top > root.bottom) break;
    }
    return best;
  }

  // ── page render ──

  function ensureRendered(idx: number): Promise<void> {
    if (!slots[idx]) return Promise.resolve();
    if (slotState(idx) === "rendered") return Promise.resolve();
    const running = renderPromises.get(idx);
    if (running) return running;
    const p = renderPage(idx).finally(() => renderPromises.delete(idx));
    renderPromises.set(idx, p);
    return p;
  }

  async function renderPage(idx: number): Promise<void> {
    const initialState = slotState(idx);
    if (!pdf || initialState === "rendered" || initialState === "rendering") return;
    const token = renderToken;
    setSlotState(idx, "rendering");
    let page: PdfPage;
    try {
      page = await pdf.getPage(idx + 1);
    } catch {
      setSlotState(idx, "");
      return;
    }
    if (token !== renderToken) {
      setSlotState(idx, "");
      return;
    }

    const at = scale;
    const vp = page.getViewport({ scale: at });
    const ratio = dpr();
    const canvas = doc.createElement("canvas");
    canvas.style.display = "block";
    canvas.width = Math.max(1, Math.floor(vp.width * ratio));
    canvas.height = Math.max(1, Math.floor(vp.height * ratio));
    canvas.style.width = `${vp.width}px`;
    canvas.style.height = `${vp.height}px`;
    const task = page.render({
      canvasContext: canvas.getContext("2d", { alpha: false }),
      viewport: vp,
      transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
    });
    renderTasks.set(idx, task);
    try {
      await task.promise;
    } catch (e) {
      renderTasks.delete(idx);
      setSlotState(idx, "");
      if ((e as { name?: string } | null)?.name !== "RenderingCancelledException")
        console.warn("[pdf] render", idx, e);
      return;
    }
    renderTasks.delete(idx);
    if (token !== renderToken) {
      setSlotState(idx, "");
      return;
    }

    const textDiv = doc.createElement("div");
    textDiv.className = "textLayer";
    textDiv.style.cssText =
      "position:absolute;inset:0;overflow:clip;line-height:1;transform-origin:0 0;z-index:2;";
    textDiv.style.width = `${vp.width}px`;
    textDiv.style.height = `${vp.height}px`;
    textDiv.style.setProperty("--scale-factor", String(at));
    textDiv.style.setProperty("--total-scale-factor", String(at));
    try {
      const tc = await textContent(idx, page);
      if (token !== renderToken) {
        setSlotState(idx, "");
        return;
      }
      const { TextLayer } = await pdfjs();
      await new TextLayer({ textContentSource: tc, container: textDiv, viewport: vp }).render();
    } catch (e) {
      console.warn("[pdf] text layer", idx, e);
    }
    if (token !== renderToken) {
      setSlotState(idx, "");
      return;
    }

    slots[idx]!.replaceChildren(canvas, textDiv);
    setSlotState(idx, "rendered");
    if (search.query) applyHighlights(idx);
  }

  function clearAllRenders(): void {
    for (const t of renderTasks.values()) {
      try {
        t.cancel();
      } catch {
        /* ignore */
      }
    }
    renderTasks.clear();
    renderPromises.clear();
    for (const slot of slots) {
      slot.replaceChildren();
      slot.dataset.state = "";
    }
  }

  async function textContent(idx: number, page?: PdfPage): Promise<PdfTextContent> {
    const cached = textContentCache.get(idx);
    if (cached) return cached;
    const p = page ?? (await pdf!.getPage(idx + 1));
    const tc = await p.getTextContent();
    textContentCache.set(idx, tc);
    return tc;
  }

  async function pageText(idx: number): Promise<string> {
    const cached = pageTextCache.get(idx);
    if (cached != null) return cached;
    const tc = await textContent(idx);
    const text = tc.items.map((it) => it.str ?? "").join("");
    pageTextCache.set(idx, text);
    return text;
  }

  // ── zoom ──

  function applyScale(): void {
    if (ready) {
      if (fit) scale = clampScale(fitScale(fit));
      renderToken++;
      clearAllRenders();
      for (let i = 0; i < numPages; i++) {
        const d = baseDims[i];
        const slot = slots[i];
        if (!d || !slot) continue;
        slot.style.width = `${Math.round(d.w * scale)}px`;
        slot.style.height = `${Math.round(d.h * scale)}px`;
      }
      forEachVisibleSlot((idx) => void ensureRendered(idx));
    }
    events.zoom({ fit, scale });
  }

  function fitScale(mode: PdfFit): number {
    const pad = 24;
    const base = baseDims[currentPage] ?? baseDims[0] ?? { w: 612, h: 792 };
    let s = (scroll.clientWidth - pad) / base.w;
    if (mode === "page") s = Math.min(s, (scroll.clientHeight - pad) / base.h);
    return s;
  }

  // ── current page ──

  function goToPage(idx: number, smooth: boolean): void {
    if (!ready) return;
    idx = Math.max(0, Math.min(numPages - 1, idx));
    slots[idx]?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    setCurrentPage(idx, false);
  }

  function setCurrentPage(idx: number, always: boolean): void {
    idx = Math.max(0, Math.min(numPages - 1, idx));
    const changed = idx !== currentPage;
    currentPage = idx;
    setActiveThumb(idx);
    if (changed || always) events.page(idx);
  }

  function onScroll(): void {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (!ready) return;
      const best = nearestSlotToCenter();
      if (best != null && best !== currentPage) setCurrentPage(best, false);
    });
  }

  // ── thumbnails ──

  function buildThumbs(): void {
    thumbObserver?.disconnect();
    thumbObserver = null;
    thumbSlots = [];
    const host = thumbsHost;
    if (!host) return;
    host.replaceChildren();
    if (!numPages) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) void renderThumb(Number((e.target as HTMLElement).dataset.index));
        }
      },
      { root: host, rootMargin: THUMB_MARGIN },
    );
    thumbObserver = observer;
    for (let i = 0; i < baseDims.length; i++) {
      const d = baseDims[i]!;
      const t = doc.createElement("button");
      t.style.cssText =
        "appearance:none;background:none;border:0;padding:0;display:flex;flex-direction:column;align-items:center;gap:3px;cursor:var(--cursor-pointer);color:inherit;";
      t.dataset.index = String(i);
      t.dataset.state = "";
      const holder = doc.createElement("span");
      // background:#fff + black drop shadow are deliberate (print-paper look,
      // same in dark mode); the border colour IS the theme token (mirrors
      // setActiveThumb's inactive state).
      holder.style.cssText = `width:${THUMB_WIDTH}px;height:${Math.round(THUMB_WIDTH * (d.h / d.w))}px;background:#fff;border:1px solid rgb(var(--c-fg) / 0.3);box-shadow:0 1px 3px rgb(0 0 0 / 0.25);display:block;overflow:hidden;`;
      const num = doc.createElement("span");
      num.style.cssText = "font-size:0.85em;opacity:0.7;";
      num.textContent = String(i + 1);
      t.append(holder, num);
      t.addEventListener("click", () => goToPage(i, true));
      host.appendChild(t);
      thumbSlots.push(t);
      observer.observe(t);
    }
    setActiveThumb(currentPage);
  }

  async function renderThumb(idx: number): Promise<void> {
    const t = thumbSlots[idx];
    if (!t || t.dataset.state || !pdf) return;
    t.dataset.state = "r";
    try {
      const page = await pdf.getPage(idx + 1);
      const vp = page.getViewport({ scale: THUMB_WIDTH / baseDims[idx]!.w });
      const ratio = dpr();
      const c = doc.createElement("canvas");
      c.width = Math.max(1, Math.floor(vp.width * ratio));
      c.height = Math.max(1, Math.floor(vp.height * ratio));
      await page.render({
        canvasContext: c.getContext("2d", { alpha: false }),
        viewport: vp,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      }).promise;
      if (thumbSlots[idx] === t) t.firstElementChild!.replaceChildren(c);
    } catch {
      t.dataset.state = "";
    }
  }

  function setActiveThumb(current: number): void {
    for (let i = 0; i < thumbSlots.length; i++) {
      const on = i === current;
      const holder = thumbSlots[i]!.firstElementChild as HTMLElement;
      holder.style.borderColor = on ? "rgb(var(--c-accent) / 1)" : "rgb(var(--c-fg) / 0.3)";
      holder.style.outline = on ? "2px solid rgb(var(--c-accent) / 0.7)" : "";
      const num = thumbSlots[i]!.lastElementChild as HTMLElement;
      num.style.opacity = on ? "1" : "0.7";
      num.style.color = on ? "rgb(var(--c-accent) / 1)" : "";
    }
    thumbSlots[current]?.scrollIntoView({ block: "nearest" });
  }

  // ── find ──

  async function runSearch(raw: string): Promise<void> {
    const query = raw.trim();
    const seq = ++searchSeq;
    search = { query, matches: [], current: -1 };
    clearAllHighlights();
    if (!query || !ready) {
      if (ready || !query) events.find({ query, matches: [], current: -1 });
      return;
    }
    const matches: Match[] = [];
    for (let i = 0; i < numPages; i++) {
      let text: string;
      try {
        text = await pageText(i);
      } catch {
        return; // the document closed under the search
      }
      if (seq !== searchSeq) return;
      let occ = 0;
      for (const at of findMatches(text, query))
        matches.push({
          page: i,
          occ: occ++,
          found: { page: i, ...snippet(text, at, query.length) },
        });
    }
    if (seq !== searchSeq) return;
    search = { query, matches, current: matches.length ? 0 : -1 };
    events.find({ query, matches: matches.map((m) => m.found), current: search.current });
    for (let i = 0; i < slots.length; i++) if (slotState(i) === "rendered") applyHighlights(i);
    if (search.current >= 0) void showMatch(0);
  }

  async function showMatch(k: number): Promise<void> {
    const { matches } = search;
    if (!matches.length) return;
    k = ((k % matches.length) + matches.length) % matches.length;
    const prev = search.current;
    search.current = k;
    const m = matches[k]!;
    const before = prev >= 0 ? matches[prev] : undefined;
    if (before && before.page !== m.page) applyHighlights(before.page);
    goToPage(m.page, false);
    await ensureRendered(m.page);
    applyHighlights(m.page);
    slots[m.page]?.querySelector(".viewer-hit.is-current")?.scrollIntoView({ block: "center" });
  }

  // Wraps each query occurrence in the rendered text layer in a <mark>.
  // Walks the layer's text nodes so it works regardless of how pdf.js split
  // spans; wraps last-to-first so earlier offsets stay valid.
  function clearMarks(layer: HTMLElement): void {
    for (const m of layer.querySelectorAll("mark.viewer-hit")) {
      const p = m.parentNode!;
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      p.removeChild(m);
    }
    layer.normalize();
  }
  function clearAllHighlights(): void {
    for (const slot of slots) {
      if (slot.dataset.state === "rendered") {
        const l = slot.querySelector<HTMLElement>(".textLayer");
        if (l) clearMarks(l);
      }
    }
  }
  function locate(
    nodes: { node: Text; start: number }[],
    pos: number,
  ): { node: Text; offset: number } | null {
    for (const it of nodes) {
      if (pos <= it.start + it.node.nodeValue!.length)
        return { node: it.node, offset: pos - it.start };
    }
    const last = nodes[nodes.length - 1];
    return last ? { node: last.node, offset: last.node.nodeValue!.length } : null;
  }
  function wrapRange(
    nodes: { node: Text; start: number }[],
    s: number,
    e: number,
  ): HTMLElement | null {
    const a = locate(nodes, s);
    const b = locate(nodes, e);
    if (!a || !b) return null;
    const range = doc.createRange();
    try {
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
    } catch {
      return null;
    }
    const mark = doc.createElement("mark");
    try {
      range.surroundContents(mark);
    } catch {
      try {
        mark.appendChild(range.extractContents());
        range.insertNode(mark);
      } catch {
        return null;
      }
    }
    return mark;
  }
  function wrapAll(layer: HTMLElement, query: string): HTMLElement[] {
    const walker = doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    const nodes: { node: Text; start: number }[] = [];
    let full = "";
    let n: Node | null;
    while ((n = walker.nextNode())) {
      nodes.push({ node: n as Text, start: full.length });
      full += n.nodeValue;
    }
    const offs = findMatches(full, query);
    const marks: HTMLElement[] = Array.from({ length: offs.length });
    for (let r = offs.length - 1; r >= 0; r--) {
      const mark = wrapRange(nodes, offs[r]!, offs[r]! + query.length);
      if (mark) {
        mark.className = "viewer-hit";
        mark.style.cssText =
          "background-color:rgb(var(--c-accent) / 0.35);color:transparent;border-radius:2px;";
        marks[r] = mark;
      }
    }
    return marks;
  }
  function applyHighlights(idx: number): void {
    const slot = slots[idx];
    if (!slot || slot.dataset.state !== "rendered") return;
    const layer = slot.querySelector<HTMLElement>(".textLayer");
    if (!layer) return;
    clearMarks(layer);
    if (!search.query) return;
    const marks = wrapAll(layer, search.query);
    const cm = search.current >= 0 ? search.matches[search.current] : undefined;
    const currentOcc = cm && cm.page === idx ? cm.occ : null;
    const current = currentOcc != null ? marks[currentOcc] : undefined;
    if (current) {
      current.classList.add("is-current");
      current.style.backgroundColor = "rgb(var(--c-accent) / 0.65)";
    }
  }

  // ── state ──

  function update(next: PdfPagesState): void {
    if (disposed) return;
    const last = applied;
    applied = next;
    if (next.document?.revision !== last.document?.revision) {
      if (next.document) {
        // A navigation asked for with this document waits for it.
        pendingNavigation = null;
        void open(next.document.bytes);
      } else {
        loadSeq++;
        teardownDoc();
      }
    }
    if (next.fit !== last.fit || next.scale !== last.scale) {
      fit = next.fit;
      if (!fit) scale = clampScale(next.scale);
      applyScale();
    }
    if (next.find !== last.find) void runSearch(next.find);
    if (next.match && next.match.revision !== last.match?.revision)
      void showMatch(next.match.index);
    if (next.navigation && next.navigation.revision !== last.navigation?.revision) {
      if (ready) goToPage(next.navigation.page, next.navigation.smooth);
      else pendingNavigation = next.navigation;
    }
  }

  function command(action: PdfPagesAction): void {
    const asked = password;
    if (!asked || asked.seq !== loadSeq) return;
    password = null;
    if (action.type === "password") {
      asked.update(action.value);
      return;
    }
    loadSeq++; // abandon this load
    destroyQuietly(asked.task);
    events.loadError({ reason: "password", message: "" });
  }

  function attachThumbnails(host: HTMLElement | null): void {
    if (host === thumbsHost) return;
    thumbObserver?.disconnect();
    thumbObserver = null;
    thumbsHost?.replaceChildren();
    thumbSlots = [];
    thumbsHost = host;
    if (ready) buildThumbs();
  }

  scroll.addEventListener("scroll", onScroll, { passive: true });
  const resizeObserver = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (fit && ready) applyScale();
    }, 120) as unknown as number;
  });
  resizeObserver.observe(scroll);

  update(initial);

  return {
    update,
    command,
    attachThumbnails,
    dispose() {
      if (disposed) return;
      loadSeq++;
      searchSeq++;
      teardownDoc();
      disposed = true;
      scroll.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
      clearTimeout(resizeTimer);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      pages.remove();
      styleEl.remove();
    },
  };
}
