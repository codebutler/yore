// sdk/platform/vendors/pdfjs.ts — pdf.js's DOM-owning rendering glue (#627
// Phase 3 §5, the viewer port). pdf.js is a vendored, third-party DOM surface
// for two reasons that don't fit `sdk/platform/canvas.ts`'s transfer-based
// `CanvasEl`: (1) `TextLayer.render()` builds its own live child `<span>`
// tree straight into a container element, with per-span inline styles keyed
// to base rules only pdf.js's own stylesheet defines — there is no "hand it a
// context" seam, the library owns real DOM; and (2) the page canvases feed
// thumbnails and a search-highlight walk built on `Range`/`TreeWalker`,
// real-DOM-only APIs. `CanvasEl` is deliberately NOT used for the page
// canvases either: pdf.js's own `page.render()` wants a genuine on-DOM
// `CanvasRenderingContext2D` from `canvas.getContext("2d", …)`, not the
// transfer-based `OffscreenCanvasRenderingContext2D` `CanvasEl` hands out (a
// canvas whose control has been transferred offscreen can no longer have
// `getContext` called on the element the way this integration needs).
//
// Per the epic's import-gate rule ("vendored DOM libs may only be imported
// from sdk/platform/vendors/**"), ALL of pdf.js's DOM glue lives here now:
// canvas + text-layer creation, the IntersectionObserver-driven lazy page
// render/release loop, thumbnails, container resize/scroll reads, and the
// search-highlight DOM walk. `js/apps/viewer/render-engine.ts` (DOM-free,
// tsconfig.nodom.json) drives it purely through the `PdfPageHost` contract
// below — page indices, scale numbers, and the same opaque `page`/
// `textContent` values it already gets from pdf-engine.ts's worker-proxied,
// DOM-free `PdfDoc.getPage()` / `page.getTextContent()`. This file is the
// only place that ever calls `.render()` on a pdf.js page, constructs a
// `TextLayer`, or touches a `Range`/`TreeWalker`.
//
// ORDERING CONTRACT (preserve exactly — this is what "IntersectionObserver-
// driven page render/release" means in practice): a document load builds ALL
// page slots and a fresh `IntersectionObserver` up front via
// `buildPageSlots()`, but does NOT start observing yet; the caller sizes
// slots and eagerly renders the synchronously-visible range (its own
// `forEachVisibleSlot` pass) BEFORE calling `observeAllPageSlots()` — so the
// observer's own initial (already-intersecting) callback never races the
// synchronous first paint. `disconnectObservers()` (called on every doc
// teardown, including the final one at engine disposal) tears the observers
// down; the next `buildPageSlots()`/`buildThumbs()` call replaces them.

import { TextLayer } from "../../../vendor/pdfjs/pdfjs.mjs";
import type { Dispose } from "../dom.ts";

/** Thumbnails render at this CSS width, px. */
export const THUMB_WIDTH = 116;
// Prerender pages within ~1.5 viewports of the scroll container.
const RENDER_MARGIN = "150% 0px";
const THUMB_MARGIN = "200% 0px";

// pdf.js's TextLayer.render() positions each span with INLINE styles that
// only make sense combined with pdf.js's own base rules (per-span
// `--font-height`/`--scale-x`/`--rotate` custom props, consumed by a
// `calc()`/`transform` rule on the PARENT selector) — this is the toolkit's
// one sanctioned "third party's own injected DOM the toolkit doesn't own"
// case (.claude/rules/gui-apps.md's `rootCss` note, CodeMirror's `.cm-editor`
// is the other). Adapted verbatim from pdf.js's web/pdf_viewer.css. Injected
// once per host, scoped to the window's shadow root alongside the pages it
// styles.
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

// ── structural slices of pdf.js's DOM-facing surface — only the members
// this file itself calls (render()/TextLayer need real DOM values, so these
// stay here rather than in the DOM-free PdfPage shape render-engine.ts holds).
interface PdfRenderTaskLike {
  promise: Promise<void>;
  cancel(): void;
}
interface PdfPageForRender {
  render(o: {
    canvasContext: CanvasRenderingContext2D | null;
    viewport: PdfPageDims;
    transform?: number[];
  }): PdfRenderTaskLike;
}
interface PdfTextContentLike {
  items: Array<{ str?: string }>;
}

/** The width/height slice of a pdf.js viewport this file's callers pass —
 *  the ACTUAL runtime value handed through by render-engine.ts is pdf.js's
 *  full viewport object (transform matrix, scale, rotation, …); this
 *  narrower type only describes the fields this file reads itself, same
 *  posture as render-engine.ts's own `PdfViewport`. */
export interface PdfPageDims {
  readonly width: number;
  readonly height: number;
}

export type PageSlotState = "" | "rendering" | "rendered";

export interface PdfPageHost {
  devicePixelRatio(): number;
  containerClientSize(): { width: number; height: number };
  scrollToTop(): void;
  onScroll(cb: () => void): Dispose;
  onContainerResize(cb: () => void): Dispose;

  /** (Re)builds one slot div per page and a fresh page `IntersectionObserver`
   *  — NOT yet observing (see the module header's ordering contract). */
  buildPageSlots(numPages: number, onIntersect: (idx: number) => void): void;
  observeAllPageSlots(): void;
  hasPageSlot(idx: number): boolean;
  pageSlotState(idx: number): PageSlotState;
  setPageSlotState(idx: number, state: PageSlotState): void;
  /** Every page index currently marked "rendered". */
  renderedPageIndices(): number[];
  sizeSlot(idx: number, widthPx: number, heightPx: number): void;
  /** Empties every slot's DOM and resets its state to "" — the
   *  cancel-all-in-flight-renders path (a rescale, or a fresh doc load). */
  clearAllSlots(): void;
  scrollSlotIntoView(idx: number, behavior: "smooth" | "auto"): void;
  /** Calls `cb(idx)` for each page slot within ~one viewport of the scroll
   *  container's visible range — the synchronous "what's visible right now"
   *  pass that runs once per scale change, ahead of the observer. */
  forEachVisibleSlot(cb: (idx: number) => void): void;
  /** The page index whose vertical center is nearest the container's
   *  vertical center, or null if there are no slots. */
  nearestSlotToCenter(): number | null;

  /** Creates the page's canvas (sized to `vp` × `dpr` device pixels) and
   *  starts pdf.js's render into it. The canvas is held pending — not yet
   *  attached to the slot — until `commitPageRender`. */
  startPageCanvasRender(
    idx: number,
    page: unknown,
    vp: PdfPageDims,
    dpr: number,
  ): { promise: Promise<void>; cancel(): void };
  /** Creates the page's text-layer container div (sized/scaled, unattached)
   *  — called unconditionally once the canvas render settles, mirroring the
   *  pre-port ordering where the container exists even if the text content
   *  fetch/render that follows fails. */
  createPageTextLayerContainer(idx: number, vp: PdfPageDims, scale: number): void;
  /** Runs pdf.js's `TextLayer` into the container `createPageTextLayerContainer`
   *  already built for this page. */
  renderPageTextLayer(idx: number, textContent: unknown, vp: PdfPageDims): Promise<void>;
  /** Attaches the pending canvas + text-layer div into the slot and marks it
   *  "rendered". */
  commitPageRender(idx: number): void;

  /** Disconnects the page + thumbnail `IntersectionObserver`s (doc teardown
   *  — both the "loading a new document" and the final engine-disposal
   *  paths run through this). */
  disconnectObservers(): void;

  /** (Re)builds one thumbnail button per page (with its own fresh, already-
   *  observing `IntersectionObserver` — thumbnails don't defer observation
   *  the way page slots do, matching the pre-port behavior). */
  buildThumbs(
    baseDims: { w: number; h: number }[],
    onIntersect: (idx: number) => void,
    onClick: (idx: number) => void,
  ): void;
  hasThumb(idx: number): boolean;
  /** "" (not yet rendered), or any non-empty string once rendering has
   *  started/finished (thumbnails render at most once — no reset). */
  thumbState(idx: number): string;
  setThumbState(idx: number, state: string): void;
  /** Renders a fresh canvas into the thumbnail and swaps it in on success —
   *  throws (without swapping) on render failure, matching pdf.js's own
   *  rejected `RenderTask.promise`. */
  renderThumbCanvas(idx: number, page: unknown, vp: PdfPageDims, dpr: number): Promise<void>;
  setActiveThumb(idx: number): void;

  clearAllHighlights(): void;
  /** Re-marks every occurrence of `query` in page `idx`'s rendered text
   *  layer; `currentOcc` (an occurrence index within THIS page, or null)
   *  gets the "current match" treatment. No-op if the page isn't rendered. */
  applyHighlights(
    idx: number,
    query: string,
    currentOcc: number | null,
    findMatches: (haystack: string, needle: string) => number[],
  ): void;
  /** Scrolls the current-match `<mark>` on page `idx` into view, if present. */
  scrollCurrentHighlightIntoView(idx: number): void;
}

export function createPdfPageHost(scrollHost: unknown, thumbsHost: unknown): PdfPageHost {
  const scroll = scrollHost as HTMLElement;
  const thumbsWrap = thumbsHost as HTMLElement;
  const doc = scroll.ownerDocument;

  const styleEl = doc.createElement("style");
  styleEl.textContent = TEXT_LAYER_CSS;
  scroll.getRootNode().appendChild(styleEl);

  const pages = doc.createElement("div");
  pages.style.cssText =
    "display:flex;flex-direction:column;align-items:center;gap:14px;padding:16px;min-height:100%;box-sizing:border-box;";
  scroll.appendChild(pages);

  let slots: HTMLElement[] = [];
  let pageObserver: IntersectionObserver | null = null;
  let thumbSlots: HTMLButtonElement[] = [];
  let thumbObserver: IntersectionObserver | null = null;
  const pendingCanvas = new Map<number, HTMLCanvasElement>();
  const pendingTextDiv = new Map<number, HTMLDivElement>();

  // ── container ──
  function devicePixelRatio(): number {
    return window.devicePixelRatio || 1;
  }
  function containerClientSize(): { width: number; height: number } {
    return { width: scroll.clientWidth, height: scroll.clientHeight };
  }
  function scrollToTop(): void {
    scroll.scrollTop = 0;
  }
  function onScroll(cb: () => void): Dispose {
    scroll.addEventListener("scroll", cb, { passive: true });
    return () => scroll.removeEventListener("scroll", cb);
  }
  function onContainerResize(cb: () => void): Dispose {
    const ro = new ResizeObserver(() => cb());
    ro.observe(scroll);
    return () => ro.disconnect();
  }

  // ── page slots ──
  function buildPageSlots(numPages: number, onIntersect: (idx: number) => void): void {
    pages.replaceChildren();
    slots = [];
    pendingCanvas.clear();
    pendingTextDiv.clear();
    pageObserver?.disconnect();
    pageObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) onIntersect(Number((e.target as HTMLElement).dataset.index));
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
  function observeAllPageSlots(): void {
    for (const s of slots) pageObserver!.observe(s);
  }
  function hasPageSlot(idx: number): boolean {
    return !!slots[idx];
  }
  function pageSlotState(idx: number): PageSlotState {
    return (slots[idx]?.dataset.state as PageSlotState | undefined) ?? "";
  }
  function setPageSlotState(idx: number, state: PageSlotState): void {
    const s = slots[idx];
    if (s) s.dataset.state = state;
  }
  function renderedPageIndices(): number[] {
    const out: number[] = [];
    for (let i = 0; i < slots.length; i++) if (slots[i].dataset.state === "rendered") out.push(i);
    return out;
  }
  function sizeSlot(idx: number, widthPx: number, heightPx: number): void {
    const slot = slots[idx];
    if (!slot) return;
    slot.style.width = `${widthPx}px`;
    slot.style.height = `${heightPx}px`;
  }
  function clearAllSlots(): void {
    for (const slot of slots) {
      slot.replaceChildren();
      slot.dataset.state = "";
    }
    pendingCanvas.clear();
    pendingTextDiv.clear();
  }
  function scrollSlotIntoView(idx: number, behavior: "smooth" | "auto"): void {
    slots[idx]?.scrollIntoView({ behavior, block: "start" });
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
      const r = slots[i].getBoundingClientRect();
      const c = r.top + r.height / 2;
      const d = Math.abs(c - mid);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
      if (r.top > root.bottom) break;
    }
    return best;
  }

  // ── per-page render ──
  function startPageCanvasRender(
    idx: number,
    page: unknown,
    vp: PdfPageDims,
    dpr: number,
  ): { promise: Promise<void>; cancel(): void } {
    const canvas = doc.createElement("canvas");
    canvas.style.display = "block";
    canvas.width = Math.max(1, Math.floor(vp.width * dpr));
    canvas.height = Math.max(1, Math.floor(vp.height * dpr));
    canvas.style.width = `${vp.width}px`;
    canvas.style.height = `${vp.height}px`;
    const ctx = canvas.getContext("2d", { alpha: false });
    pendingCanvas.set(idx, canvas);
    return (page as PdfPageForRender).render({
      canvasContext: ctx,
      viewport: vp,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    });
  }
  function createPageTextLayerContainer(idx: number, vp: PdfPageDims, scale: number): void {
    const textDiv = doc.createElement("div");
    textDiv.className = "textLayer";
    textDiv.style.cssText =
      "position:absolute;inset:0;overflow:clip;line-height:1;transform-origin:0 0;z-index:2;";
    textDiv.style.width = `${vp.width}px`;
    textDiv.style.height = `${vp.height}px`;
    textDiv.style.setProperty("--scale-factor", String(scale));
    textDiv.style.setProperty("--total-scale-factor", String(scale));
    pendingTextDiv.set(idx, textDiv);
  }
  async function renderPageTextLayer(
    idx: number,
    textContent: unknown,
    vp: PdfPageDims,
  ): Promise<void> {
    const textDiv = pendingTextDiv.get(idx);
    if (!textDiv) return;
    const TextLayerCtor = TextLayer as unknown as new (o: {
      textContentSource: PdfTextContentLike;
      container: HTMLElement;
      viewport: PdfPageDims;
    }) => { render(): Promise<void> };
    const tl = new TextLayerCtor({
      textContentSource: textContent as PdfTextContentLike,
      container: textDiv,
      viewport: vp,
    });
    await tl.render();
  }
  function commitPageRender(idx: number): void {
    const slot = slots[idx];
    const canvas = pendingCanvas.get(idx);
    const textDiv = pendingTextDiv.get(idx);
    if (!slot || !canvas || !textDiv) return;
    slot.replaceChildren(canvas, textDiv);
    slot.dataset.state = "rendered";
    pendingCanvas.delete(idx);
    pendingTextDiv.delete(idx);
  }

  function disconnectObservers(): void {
    pageObserver?.disconnect();
    pageObserver = null;
    thumbObserver?.disconnect();
    thumbObserver = null;
    pendingCanvas.clear();
    pendingTextDiv.clear();
  }

  // ── thumbnails ──
  function buildThumbs(
    baseDims: { w: number; h: number }[],
    onIntersect: (idx: number) => void,
    onClick: (idx: number) => void,
  ): void {
    thumbsWrap.replaceChildren();
    thumbSlots = [];
    thumbObserver?.disconnect();
    thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) onIntersect(Number((e.target as HTMLElement).dataset.index));
        }
      },
      { root: thumbsWrap, rootMargin: THUMB_MARGIN },
    );

    for (let i = 0; i < baseDims.length; i++) {
      const d = baseDims[i];
      const t = doc.createElement("button");
      t.style.cssText =
        "appearance:none;background:none;border:0;padding:0;display:flex;flex-direction:column;align-items:center;gap:3px;cursor:var(--cursor-pointer);color:inherit;";
      t.dataset.index = String(i);
      t.dataset.state = "";
      const holder = doc.createElement("span");
      // background:#fff + black drop shadow are deliberate (print-paper look,
      // same in dark mode); the border color IS the theme token (mirrors
      // setActiveThumb's inactive state).
      holder.style.cssText = `width:${THUMB_WIDTH}px;height:${Math.round(THUMB_WIDTH * (d.h / d.w))}px;background:#fff;border:1px solid rgb(var(--c-fg) / 0.3);box-shadow:0 1px 3px rgb(0 0 0 / 0.25);display:block;overflow:hidden;`;
      const num = doc.createElement("span");
      num.style.cssText = "font-size:0.85em;opacity:0.7;";
      num.textContent = String(i + 1);
      t.append(holder, num);
      t.addEventListener("click", () => onClick(i));
      thumbsWrap.appendChild(t);
      thumbSlots.push(t);
      thumbObserver!.observe(t);
    }
  }
  function hasThumb(idx: number): boolean {
    return !!thumbSlots[idx];
  }
  function thumbState(idx: number): string {
    return thumbSlots[idx]?.dataset.state ?? "";
  }
  function setThumbState(idx: number, state: string): void {
    const t = thumbSlots[idx];
    if (t) t.dataset.state = state;
  }
  async function renderThumbCanvas(
    idx: number,
    page: unknown,
    vp: PdfPageDims,
    dpr: number,
  ): Promise<void> {
    const t = thumbSlots[idx];
    if (!t) return;
    const c = doc.createElement("canvas");
    c.width = Math.max(1, Math.floor(vp.width * dpr));
    c.height = Math.max(1, Math.floor(vp.height * dpr));
    const ctx = c.getContext("2d", { alpha: false });
    await (page as PdfPageForRender).render({
      canvasContext: ctx,
      viewport: vp,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    }).promise;
    t.firstElementChild!.replaceChildren(c);
  }
  function setActiveThumb(current: number): void {
    for (let i = 0; i < thumbSlots.length; i++) {
      const on = i === current;
      thumbSlots[i].style.borderColor = "";
      const holder = thumbSlots[i].firstElementChild as HTMLElement;
      holder.style.borderColor = on ? "rgb(var(--c-accent) / 1)" : "rgb(var(--c-fg) / 0.3)";
      holder.style.outline = on ? "2px solid rgb(var(--c-accent) / 0.7)" : "";
      const num = thumbSlots[i].lastElementChild as HTMLElement;
      num.style.opacity = on ? "1" : "0.7";
      num.style.color = on ? "rgb(var(--c-accent) / 1)" : "";
    }
    thumbSlots[current]?.scrollIntoView({ block: "nearest" });
  }

  // ── search highlighting ──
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
  function wrapAll(
    layer: HTMLElement,
    query: string,
    findMatches: (haystack: string, needle: string) => number[],
  ): HTMLElement[] {
    const walker = doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    const nodes: { node: Text; start: number }[] = [];
    let full = "";
    let n: Node | null;
    while ((n = walker.nextNode())) {
      nodes.push({ node: n as Text, start: full.length });
      full += n.nodeValue;
    }
    const offs = findMatches(full, query);
    const qlen = query.length;
    const marks: HTMLElement[] = Array.from({ length: offs.length });
    for (let r = offs.length - 1; r >= 0; r--) {
      const mark = wrapRange(nodes, offs[r], offs[r] + qlen);
      if (mark) {
        mark.className = "viewer-hit";
        mark.style.cssText =
          "background-color:rgb(var(--c-accent) / 0.35);color:transparent;border-radius:2px;";
        marks[r] = mark;
      }
    }
    return marks;
  }
  function applyHighlights(
    idx: number,
    query: string,
    currentOcc: number | null,
    findMatches: (haystack: string, needle: string) => number[],
  ): void {
    const slot = slots[idx];
    if (!slot || slot.dataset.state !== "rendered") return;
    const layer = slot.querySelector<HTMLElement>(".textLayer");
    if (!layer) return;
    clearMarks(layer);
    if (!query) return;
    const marks = wrapAll(layer, query, findMatches);
    if (currentOcc != null && marks[currentOcc]) {
      marks[currentOcc].classList.add("is-current");
      marks[currentOcc].style.backgroundColor = "rgb(var(--c-accent) / 0.65)";
    }
  }
  function scrollCurrentHighlightIntoView(idx: number): void {
    const cur = slots[idx]?.querySelector(".viewer-hit.is-current");
    cur?.scrollIntoView({ block: "center" });
  }

  return {
    devicePixelRatio,
    containerClientSize,
    scrollToTop,
    onScroll,
    onContainerResize,
    buildPageSlots,
    observeAllPageSlots,
    hasPageSlot,
    pageSlotState,
    setPageSlotState,
    renderedPageIndices,
    sizeSlot,
    clearAllSlots,
    scrollSlotIntoView,
    forEachVisibleSlot,
    nearestSlotToCenter,
    startPageCanvasRender,
    createPageTextLayerContainer,
    renderPageTextLayer,
    commitPageRender,
    disconnectObservers,
    buildThumbs,
    hasThumb,
    thumbState,
    setThumbState,
    renderThumbCanvas,
    setActiveThumb,
    clearAllHighlights,
    applyHighlights,
    scrollCurrentHighlightIntoView,
  };
}
