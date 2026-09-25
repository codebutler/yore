// Viewer's rendering engine — the toolkit port's counterpart to the classic
// index.js's page-rendering machinery. Continuous vertical scroll of lazily
// rendered pages (IntersectionObserver-driven), thumbnails, and the DOM
// text-layer search-highlight walk are genuinely DOM/pdf.js-bound, but per
// the epic's import-gate rule ("vendored DOM libs may only be imported from
// sdk/platform/vendors/**") that DOM/pdf.js glue itself lives in
// sdk/platform/vendors/pdfjs.ts now, not here — this file is DOM-FREE
// (tsconfig.nodom.json), orchestrating scale/search/outline/navigation state
// and driving the vendor wrapper's `PdfPageHost` contract purely with page
// indices, scale numbers, and the same worker-proxied `PdfDoc`/`PdfPage`
// values pdf-engine.ts already hands out (no DOM either). Everything else
// (toolbar state, outline tree, search results, empty/loading overlays) is
// toolkit-native and driven by writing the view's signals — this file never
// builds or styles a widget itself.
//
// DOM-free driver: checked with the no-DOM lib by tsconfig.nodom.json. The
// The page and thumbnail widgets expose a capability-specific surface; no
// native host or generic renderer escape reaches this driver.

import { readBlob, stat } from "../../../sdk/system/files.ts";
import { pickPath } from "../../../sdk/system/dialog/internal/file-picker.ts";
import { dialogsFor } from "../../../sdk/system/dialog.ts";
import { loadDocument } from "./pdf-engine.ts";
import { clampScale, nextZoom, parsePageInput, findMatches, snippet, formatZoom } from "./store.ts";
import { PDF_THUMB_WIDTH } from "../../../sdk/gui/toolkit.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import type { ViewerViewHandle, SearchMatchItem } from "./view.ts";

const MAX_DPR = 2; // cap canvas backing scale to bound memory
const RESULT_CAP = 300; // most search results to list at once

const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 4];

// ── structural slices of the pdf.js surface (pdf-engine.js, checkJs:false) ──
// DOM-free on purpose: only the members this file itself reads/calls. The
// `.render()` call and the real `CanvasRenderingContext2D` it needs live in
// sdk/platform/vendors/pdfjs.ts, which this file never names.
interface PdfViewport {
  width: number;
  height: number;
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
  destroy(): void;
}
interface SearchMatch {
  page: number;
  occ: number;
  snip: { before: string; match: string; after: string };
}
interface OutlineNode {
  id: string;
  label: string;
  children?: OutlineNode[];
}

function basename(path: string | undefined | null): string {
  if (!path) return "Viewer";
  const parts = String(path).split("/");
  return parts[parts.length - 1] || "Viewer";
}

function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let t = 0;
  return (...args: A) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export interface ViewerEngine {
  loadPath(path: string): Promise<void>;
  openViaPicker(): Promise<void>;
  toggleSidebar(): void;
  onTabChange(val: string): void;
  openFind(): void;
  zoomIn(): void;
  zoomOut(): void;
  goToPage(idx: number): void;
  goPrev(): void;
  goNext(): void;
  commitPageInput(raw: string): void;
  onZoomChange(val: string): void;
  onOutlineSelect(id: string): void;
  onSearchInput(v: string): void;
  onSearchEnter(shift: boolean): void;
  onMatchClick(k: number): void;
  dispose(): void;
}

export function mountViewerEngine(window: Window, view: ViewerViewHandle): ViewerEngine {
  // Password prompt / bad-file alert are about the document THIS window opened.
  const dlg = dialogsFor(window);
  const host = view.pages.connect(view.thumbnails);

  const v = {
    ready: false,
    pdf: null as PdfDoc | null,
    numPages: 0,
    baseDims: [] as Array<{ w: number; h: number }>,
    scale: 1,
    fitMode: "width" as string | null, // 'width' | 'page' | null (explicit %)
    currentPage: 0,
    renderToken: 0,
    renderTasks: new Map<number, PdfRenderTask>(),
    renderPromises: new Map<number, Promise<void>>(),
    textContentCache: new Map<number, PdfTextContent>(),
    pageTextCache: new Map<number, string>(),
    outlineDest: new Map<string, unknown>(),
    loadSeq: 0,
    searchSeq: 0,
    scrollRaf: 0,
    search: { query: "", matches: [] as SearchMatch[], current: -1 },
  };

  const dpr = () => Math.min(MAX_DPR, host.devicePixelRatio());

  // ── Zoom select sync ─────────────────────────────────────────────

  function syncZoomSelect(): void {
    const opts: { value: string; label: string }[] = [
      { value: "fit-width", label: "Fit width" },
      { value: "fit-page", label: "Fit page" },
    ];
    let cur: string;
    if (v.fitMode) {
      cur = `fit-${v.fitMode}`;
    } else {
      const match = ZOOM_PRESETS.find((p) => Math.abs(p - v.scale) < 1e-3);
      if (match != null) cur = String(match);
      else {
        opts.push({ value: String(v.scale), label: formatZoom(v.scale) });
        cur = String(v.scale);
      }
    }
    for (const p of ZOOM_PRESETS) opts.push({ value: String(p), label: formatZoom(p) });
    view.zoomOptions.set(opts);
    view.zoomValue.set(cur);
  }
  function updateZoomStatus(): void {
    view.statusZoomText.set(formatZoom(v.scale));
  }

  // ── Open / load ─────────────────────────────────────────────────

  async function loadPath(path: string): Promise<void> {
    const seq = ++v.loadSeq;
    view.loadingVisible.set(true);
    view.emptyVisible.set(false);
    let task: PdfLoadTask | null = null;
    try {
      const blob = await readBlob(path);
      const buf = await blob.arrayBuffer();
      if (seq !== v.loadSeq) return;
      task = loadDocument(new Uint8Array(buf), {
        onPassword: (update: (pw: string) => void, reason: number) =>
          askPassword(update, reason, task, seq),
      }) as PdfLoadTask;
      const pdf = await task.promise;
      if (seq !== v.loadSeq) {
        try {
          pdf.destroy();
        } catch {
          /* ignore */
        }
        return;
      }
      await buildDocUI(pdf, path);
    } catch (err) {
      if (seq !== v.loadSeq) return;
      console.warn("[viewer] open failed", err);
      const msg = (err as { message?: string } | null)?.message;
      showError(msg ? `Couldn't open this PDF — ${msg}` : "Couldn't open this PDF.");
    } finally {
      if (seq === v.loadSeq) view.loadingVisible.set(false);
    }
  }

  function askPassword(
    update: (pw: string) => void,
    reason: number,
    task: PdfLoadTask | null,
    seq: number,
  ): void {
    if (seq !== v.loadSeq) return;
    const msg =
      reason === 2
        ? "Incorrect password — try again:"
        : "This document is password-protected. Enter its password:";
    dlg.prompt(msg, { title: "Password required" }).then((pw) => {
      if (seq !== v.loadSeq) return;
      if (pw == null) {
        v.loadSeq++; // abandon this load
        try {
          task?.destroy();
        } catch {
          /* ignore */
        }
        view.loadingVisible.set(false);
        showError("This document is password-protected.");
      } else {
        update(pw);
      }
    });
  }

  async function openViaPicker(): Promise<void> {
    const path = await pickPath({ title: "Open PDF", mode: "file", okLabel: "Open" });
    if (!path) return;
    const st = await stat(path).catch(() => null);
    const isPdf =
      st && (st.mime === "application/pdf" || /\.pdf$/i.test(st.origName || st.name || path));
    if (!isPdf) {
      await dlg.alert("That file isn't a PDF.", { title: "Can't open" });
      return;
    }
    loadPath(path);
  }

  async function buildDocUI(pdf: PdfDoc, path: string): Promise<void> {
    teardownDoc();
    v.pdf = pdf;
    v.numPages = pdf.numPages;
    v.baseDims = await computeBaseDims(pdf);
    v.currentPage = 0;
    v.search = { query: "", matches: [], current: -1 };
    view.searchQuery.set("");
    renderResults();

    window.title(basename(path));

    // Builds all slots + a fresh (not-yet-observing) IntersectionObserver —
    // see pdfjs.ts's module header for why observation starts only after the
    // synchronous applyScale()/renderVisible() pass below.
    host.buildPageSlots(v.numPages, ensureRendered);

    buildThumbs();
    await buildOutline();

    v.ready = true;
    applyScale(); // sizes slots, renders the visible range
    host.scrollToTop();
    view.emptyVisible.set(false);
    setCurrentPage(0);
    view.pageTotalText.set(`of ${v.numPages}`);
    host.observeAllPageSlots();
  }

  async function computeBaseDims(pdf: PdfDoc): Promise<{ w: number; h: number }[]> {
    const dims: { w: number; h: number }[] = Array.from({ length: pdf.numPages });
    for (let i = 0; i < pdf.numPages; i++) {
      const page = await pdf.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      dims[i] = { w: vp.width, h: vp.height };
    }
    return dims;
  }

  function teardownDoc(): void {
    v.renderToken++;
    for (const t of v.renderTasks.values()) {
      try {
        t.cancel();
      } catch {
        /* ignore */
      }
    }
    v.renderTasks.clear();
    v.renderPromises.clear();
    host.disconnectObservers();
    v.textContentCache.clear();
    v.pageTextCache.clear();
    v.outlineDest.clear();
    if (v.pdf) {
      try {
        v.pdf.destroy();
      } catch {
        /* ignore */
      }
      v.pdf = null;
    }
    v.ready = false;
  }

  // ── Page rendering ──────────────────────────────────────────────

  function ensureRendered(idx: number): Promise<void> {
    if (!host.hasPageSlot(idx)) return Promise.resolve();
    if (host.pageSlotState(idx) === "rendered") return Promise.resolve();
    if (v.renderPromises.has(idx)) return v.renderPromises.get(idx)!;
    const p = renderPage(idx).finally(() => v.renderPromises.delete(idx));
    v.renderPromises.set(idx, p);
    return p;
  }

  async function renderPage(idx: number): Promise<void> {
    if (!host.hasPageSlot(idx)) return;
    const initialState = host.pageSlotState(idx);
    if (initialState === "rendered" || initialState === "rendering") return;
    const token = v.renderToken;
    host.setPageSlotState(idx, "rendering");
    let page: PdfPage;
    try {
      page = await v.pdf!.getPage(idx + 1);
    } catch {
      host.setPageSlotState(idx, "");
      return;
    }
    if (token !== v.renderToken) {
      host.setPageSlotState(idx, "");
      return;
    }

    const scale = v.scale;
    const vp = page.getViewport({ scale });
    const ratio = dpr();
    const task = host.startPageCanvasRender(idx, page, vp, ratio);
    v.renderTasks.set(idx, task);
    try {
      await task.promise;
    } catch (e) {
      v.renderTasks.delete(idx);
      host.setPageSlotState(idx, "");
      if (e && (e as { name?: string }).name !== "RenderingCancelledException")
        console.warn("[viewer] render", idx, e);
      return;
    }
    v.renderTasks.delete(idx);
    if (token !== v.renderToken) {
      host.setPageSlotState(idx, "");
      return;
    }

    host.createPageTextLayerContainer(idx, vp, scale);
    try {
      const tc = await getTextContentCached(idx, page);
      if (token !== v.renderToken) {
        host.setPageSlotState(idx, "");
        return;
      }
      await host.renderPageTextLayer(idx, tc, vp);
    } catch (e) {
      console.warn("[viewer] textlayer", idx, e);
    }

    host.commitPageRender(idx);
    if (v.search.query) applyHighlights(idx);
  }

  function renderVisible(): void {
    host.forEachVisibleSlot(ensureRendered);
  }

  function clearAllRenders(): void {
    for (const t of v.renderTasks.values()) {
      try {
        t.cancel();
      } catch {
        /* ignore */
      }
    }
    v.renderTasks.clear();
    v.renderPromises.clear();
    host.clearAllSlots();
  }

  async function getTextContentCached(idx: number, page?: PdfPage): Promise<PdfTextContent> {
    if (v.textContentCache.has(idx)) return v.textContentCache.get(idx)!;
    const p = page || (await v.pdf!.getPage(idx + 1));
    const tc = await p.getTextContent();
    v.textContentCache.set(idx, tc);
    return tc;
  }

  async function pageText(idx: number): Promise<string> {
    if (v.pageTextCache.has(idx)) return v.pageTextCache.get(idx) as string;
    const tc = await getTextContentCached(idx);
    const text = tc.items.map((it) => ("str" in it ? it.str : "")).join("");
    v.pageTextCache.set(idx, text);
    return text;
  }

  // ── Zoom / fit ──────────────────────────────────────────────────

  function applyScale(): void {
    if (!v.ready) return;
    if (v.fitMode) v.scale = clampScale(computeFitScale(v.fitMode));
    v.renderToken++;
    clearAllRenders();
    for (let i = 0; i < v.numPages; i++) {
      const d = v.baseDims[i];
      if (d) host.sizeSlot(i, Math.round(d.w * v.scale), Math.round(d.h * v.scale));
    }
    renderVisible();
    syncZoomSelect();
    updateZoomStatus();
  }

  function computeFitScale(mode: string): number {
    const pad = 24;
    const base = v.baseDims[v.currentPage] || v.baseDims[0] || { w: 612, h: 792 };
    const { width, height } = host.containerClientSize();
    const availW = width - pad;
    let s = availW / base.w;
    if (mode === "page") {
      const availH = height - pad;
      s = Math.min(s, availH / base.h);
    }
    return s;
  }

  function zoomIn(): void {
    v.fitMode = null;
    v.scale = clampScale(nextZoom(v.scale, 1));
    applyScale();
  }
  function zoomOut(): void {
    v.fitMode = null;
    v.scale = clampScale(nextZoom(v.scale, -1));
    applyScale();
  }
  function setScalePreset(s: number): void {
    if (!Number.isFinite(s)) return;
    v.fitMode = null;
    v.scale = clampScale(s);
    applyScale();
  }
  function setFit(mode: string): void {
    v.fitMode = mode;
    applyScale();
  }

  const scheduleFit = debounce(() => {
    if (v.fitMode && v.ready) applyScale();
  }, 120);

  // ── Navigation / current page ───────────────────────────────────

  function goToPage(
    idx: number,
    { behavior = "smooth" }: { behavior?: "smooth" | "auto" } = {},
  ): void {
    idx = Math.max(0, Math.min(v.numPages - 1, idx));
    if (!host.hasPageSlot(idx)) return;
    host.scrollSlotIntoView(idx, behavior);
    setCurrentPage(idx);
  }

  function setCurrentPage(idx: number): void {
    idx = Math.max(0, Math.min(v.numPages - 1, idx));
    v.currentPage = idx;
    if (!view.pageInputFocused.get()) view.pageInputValue.set(String(idx + 1));
    view.statusPageText.set(`Page ${idx + 1} of ${v.numPages}`);
    host.setActiveThumb(idx);
  }

  function commitPageInput(raw: string): void {
    const n = parsePageInput(raw, v.numPages);
    if (n == null) {
      view.pageInputValue.set(String(v.currentPage + 1));
      return;
    }
    goToPage(n - 1);
  }

  function onScroll(): void {
    if (v.scrollRaf) return;
    v.scrollRaf = requestAnimationFrame(() => {
      v.scrollRaf = 0;
      updateCurrentPage();
    });
  }

  function updateCurrentPage(): void {
    const best = host.nearestSlotToCenter();
    if (best == null) return;
    if (best !== v.currentPage) setCurrentPage(best);
  }

  // ── Thumbnails ──────────────────────────────────────────────────

  function buildThumbs(): void {
    host.buildThumbs(v.baseDims, renderThumb, (idx) => goToPage(idx));
    host.setActiveThumb(v.currentPage);
  }

  async function renderThumb(idx: number): Promise<void> {
    if (!host.hasThumb(idx) || host.thumbState(idx)) return;
    host.setThumbState(idx, "r");
    let page: PdfPage;
    try {
      page = await v.pdf!.getPage(idx + 1);
    } catch {
      host.setThumbState(idx, "");
      return;
    }
    const d = v.baseDims[idx];
    const scaleT = PDF_THUMB_WIDTH / d.w;
    const vp = page.getViewport({ scale: scaleT });
    const ratio = dpr();
    try {
      await host.renderThumbCanvas(idx, page, vp, ratio);
    } catch {
      host.setThumbState(idx, "");
    }
  }

  // ── Outline ─────────────────────────────────────────────────────

  async function buildOutline(): Promise<void> {
    let outline: PdfOutlineItem[] | null = null;
    try {
      outline = await v.pdf!.getOutline();
    } catch {
      /* no outline */
    }
    v.outlineDest.clear();
    if (!outline || !outline.length) {
      view.outlineNodes.set([]);
      return;
    }
    let id = 0;
    const toNodes = (items: PdfOutlineItem[]): OutlineNode[] =>
      items.map((it) => {
        const nid = `o${id++}`;
        v.outlineDest.set(nid, it.dest);
        const node: OutlineNode = { id: nid, label: it.title || "Untitled" };
        if (it.items && it.items.length) node.children = toNodes(it.items);
        return node;
      });
    const nodes = toNodes(outline);
    view.outlineExpanded.set(new Set(nodes.map((n) => n.id)));
    view.outlineNodes.set(nodes);
  }

  async function onOutlineSelect(id: string): Promise<void> {
    const dest = v.outlineDest.get(id);
    const pi = await resolveDest(dest);
    if (pi != null) goToPage(pi, { behavior: "auto" });
  }

  async function resolveDest(dest: unknown): Promise<number | null> {
    if (!dest) return null;
    try {
      const explicit = typeof dest === "string" ? await v.pdf!.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || !explicit[0]) return null;
      return await v.pdf!.getPageIndex(explicit[0]);
    } catch {
      return null;
    }
  }

  // ── Search ──────────────────────────────────────────────────────

  function countLabel(matches: SearchMatch[]): string {
    return matches.length
      ? `${matches.length} match${matches.length === 1 ? "" : "es"}`
      : "No matches";
  }

  async function runSearch(raw: string): Promise<void> {
    const query = raw.trim();
    const seq = ++v.searchSeq;
    v.search.query = query;
    host.clearAllHighlights();
    if (!query) {
      v.search.matches = [];
      v.search.current = -1;
      renderResults();
      return;
    }
    const matches: SearchMatch[] = [];
    for (let i = 0; i < v.numPages; i++) {
      const text = await pageText(i);
      if (seq !== v.searchSeq) return;
      const idxs = findMatches(text, query);
      let occ = 0;
      for (const at of idxs)
        matches.push({ page: i, occ: occ++, snip: snippet(text, at, query.length) });
    }
    if (seq !== v.searchSeq) return;
    v.search.matches = matches;
    v.search.current = matches.length ? 0 : -1;
    renderResults();
    for (const idx of host.renderedPageIndices()) applyHighlights(idx);
    if (v.search.current >= 0) gotoMatch(0);
  }
  const scheduleSearch = debounce((raw: string) => runSearch(raw), 200);

  function onSearchInput(raw: string): void {
    view.searchQuery.set(raw);
    scheduleSearch(raw);
  }
  function onSearchEnter(shift: boolean): void {
    if (v.search.matches.length) gotoMatch(v.search.current + (shift ? -1 : 1));
  }

  function renderResults(): void {
    const { matches, query } = v.search;
    view.searchSummaryVisible.set(!!query);
    if (query) view.searchSummary.set(countLabel(matches));
    view.searchEmptyVisible.set(!!query && matches.length === 0);
    const shown: SearchMatchItem[] = matches.slice(0, RESULT_CAP).map((m, k) => ({
      k,
      page: m.page,
      before: m.snip.before,
      match: m.snip.match,
      after: m.snip.after,
    }));
    view.searchMatches.set(shown);
    view.searchCurrent.set(v.search.current);
  }

  async function gotoMatch(k: number): Promise<void> {
    const { matches } = v.search;
    if (!matches.length) return;
    k = ((k % matches.length) + matches.length) % matches.length;
    const prev = v.search.current;
    v.search.current = k;
    view.searchCurrent.set(k);
    const m = matches[k];
    if (prev >= 0 && matches[prev] && matches[prev].page !== m.page)
      applyHighlights(matches[prev].page);
    goToPage(m.page, { behavior: "auto" });
    await ensureRendered(m.page);
    applyHighlights(m.page);
    host.scrollCurrentHighlightIntoView(m.page);
  }

  function onMatchClick(k: number): void {
    gotoMatch(k);
  }

  // The current match's occurrence index on `pageIdx` (or null if the
  // current match isn't on this page) — the vendor host does the actual
  // <mark>-wrapping DOM walk.
  function applyHighlights(pageIdx: number): void {
    const cm = v.search.current >= 0 ? v.search.matches[v.search.current] : null;
    const currentOcc = cm && cm.page === pageIdx ? cm.occ : null;
    host.applyHighlights(pageIdx, v.search.query, currentOcc, findMatches);
  }

  // ── Panels / window ─────────────────────────────────────────────

  function toggleSidebar(): void {
    view.sidebarShown.set(!view.sidebarShown.get());
  }
  function onTabChange(val: string): void {
    // Deferred a tick so the pane is visible (unhidden) before focus lands
    // — matches the classic's setTimeout(…, 0) in switchPanel().
    if (val === "search") setTimeout(() => view.focusSearch(), 0);
  }
  function openFind(): void {
    view.sidebarShown.set(true);
    view.activeTab.set("search");
  }

  function showError(msg: string): void {
    view.emptyMsg.set(msg);
    view.emptyVisible.set(true);
  }

  // ── Wiring ────────────────────────────────────────────────────────

  const disposeScroll = host.onScroll(onScroll);
  const disposeResize = host.onContainerResize(() => scheduleFit());

  window.onKey(onKey);
  syncZoomSelect();

  function onKey(e: {
    inText: boolean;
    meta: boolean;
    ctrl: boolean;
    alt: boolean;
    key: string;
  }): boolean {
    if (e.inText) return false;
    if ((e.meta || e.ctrl) && (e.key === "f" || e.key === "F")) {
      openFind();
      return true;
    }
    if (e.alt) return false;
    if (e.meta || e.ctrl) {
      if (e.key === "+" || e.key === "=") {
        zoomIn();
        return true;
      }
      if (e.key === "-") {
        zoomOut();
        return true;
      }
      return false;
    }
    switch (e.key) {
      case "+":
      case "=":
        zoomIn();
        return true;
      case "-":
        zoomOut();
        return true;
      case "ArrowRight":
      case "PageDown":
        goToPage(v.currentPage + 1);
        return true;
      case "ArrowLeft":
      case "PageUp":
        goToPage(v.currentPage - 1);
        return true;
      case "Home":
        goToPage(0);
        return true;
      case "End":
        goToPage(v.numPages - 1);
        return true;
    }
    return false;
  }

  function onZoomChange(val: string): void {
    if (val === "fit-width") setFit("width");
    else if (val === "fit-page") setFit("page");
    else setScalePreset(parseFloat(val));
  }

  function onOutlineSelectHandler(id: string): void {
    void onOutlineSelect(id);
  }

  function dispose(): void {
    teardownDoc();
    disposeScroll();
    disposeResize();
  }

  return {
    loadPath,
    openViaPicker,
    toggleSidebar,
    onTabChange,
    openFind,
    zoomIn,
    zoomOut,
    goToPage: (idx: number) => goToPage(idx),
    goPrev: () => goToPage(v.currentPage - 1),
    goNext: () => goToPage(v.currentPage + 1),
    commitPageInput,
    onZoomChange,
    onOutlineSelect: onOutlineSelectHandler,
    onSearchInput,
    onSearchEnter,
    onMatchClick,
    dispose,
  };
}
