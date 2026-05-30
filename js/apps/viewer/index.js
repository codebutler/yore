// Viewer — a PDF document viewer. Continuous vertical scroll of lazily
// rendered pages (IntersectionObserver-driven), with a collapsible side
// panel offering page thumbnails, the document outline, and find-in-
// document. Read-only, single-window: opening another PDF retargets the
// one window (Flick's model). pdf.js lives behind pdf-engine.js; pure
// zoom/search math lives in viewer-util.js.
//
// Shell (toolbar, sidebar tabs/panels, statusbar) is declarative pc-ui;
// the page slot column, thumbnail column, outline tree, search results
// list, and text-layer highlight wrapping stay imperative via refs.
// Recreating those as Solid components per state change would defeat
// the IntersectionObserver-driven lazy-render that keeps a 200-page
// PDF responsive — the imperative DOM-poking is the whole point.

import { createMutable, onCleanup } from "solid-js";
import {
  defineApp,
  importCss,
  h,
  VStack,
  HStack,
  Box,
  TextField,
  useKeyHandler,
} from "pc-ui";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { tooltip } from "../../tooltip.js";
import { readBlob, stat } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { alertDialog, promptDialog } from "../../dialog.js";
import { loadDocument, TextLayer } from "./pdf-engine.js";
import {
  clampScale,
  nextZoom,
  parsePageInput,
  findMatches,
  snippet,
  formatZoom,
} from "./viewer-util.js";

const styleSheet = importCss(import.meta.url, "./style.css");

const THUMB_WIDTH = 116; // px; thumbnails render at this CSS width
const RENDER_MARGIN = "150% 0px"; // prerender pages within ~1.5 viewports
const MAX_DPR = 2; // cap canvas backing scale to bound memory
const RESULT_CAP = 300; // most search results to list at once

const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 4];

function basename(path) {
  if (!path) return "Viewer";
  const parts = String(path).split("/");
  return parts[parts.length - 1] || "Viewer";
}

function debounce(fn, ms) {
  let t = 0;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// Per-instance API surface filled in on Solid mount so the wrapped
// create() below can route show(path) / openFile(entry) through to the
// live closure (defineApp's create() doesn't natively accept args to
// show()). Mirrors flick's pattern.
/** @type {any} */
let _exposedApi = {};

function Viewer() {
  const win = activeWin.current;
  // Mutable so panel visibility / sidebar collapse / loading overlay /
  // empty-state copy can be driven reactively. Everything that needs
  // to repaint frequently (current page, zoom %, page count badge) is
  // mirrored into plain locals to avoid Solid bookkeeping on hot paths.
  const ui = createMutable({
    sidebarCollapsed: false,
    activePanel: "thumbs", // 'thumbs' | 'outline' | 'search'
    loading: false,
    emptyVisible: true,
    emptyMsg: "No document open",
    pageInputValue: "1",
    pageTotalText: "of 1",
    statusPageText: "—",
    statusZoomText: "100%",
    searchSummaryText: "",
    searchSummaryVisible: false,
    searchEmptyVisible: false,
    outlineHidden: true,
    outlineEmptyHidden: false,
  });

  // Closure-local DOM refs captured via ref callbacks. Imperative
  // rendering paths read these (page slots column, thumbs, outline,
  // results list, text-layer search highlights).
  /** @type {HTMLElement | null} */ let scrollEl = null;
  /** @type {HTMLElement | null} */ let pagesEl = null;
  /** @type {HTMLElement | null} */ let thumbsEl = null;
  /** @type {any} */ let outlineEl = null; // <cb-tree>
  /** @type {any} */ let zoomSelectEl = null; // <cb-select>
  /** @type {HTMLInputElement | null} */ let pageInputEl = null;
  /** @type {HTMLInputElement | null} */ let searchInputEl = null;
  /** @type {HTMLElement | null} */ let resultsEl = null;
  /** @type {any} */ let tabsEl = null; // <cb-tabs>
  /** @type {HTMLElement | null} */ let appRoot = null; // shadow root container

  // Per-document state. Reset on each new load; never mutated reactively
  // (we use direct DOM updates for the page list / canvases / text layers
  // because the lazy-render IntersectionObserver is the source of truth).
  /** @type {any} */ let pdf = null;
  let numPages = 0;
  /** @type {Array<{w:number,h:number}>} */ let baseDims = [];
  /** @type {HTMLElement[]} */ let slots = [];
  /** @type {HTMLElement[]} */ let thumbSlots = [];
  let scale = 1;
  /** @type {"width"|"page"|null} */ let fitMode = "width";
  let currentPage = 0;
  let renderToken = 0;
  /** @type {Map<number, any>} */ const renderTasks = new Map();
  /** @type {Map<number, Promise<any>>} */ const renderPromises = new Map();
  /** @type {Map<number, any>} */ const textContentCache = new Map();
  /** @type {Map<number, string>} */ const pageTextCache = new Map();
  /** @type {IntersectionObserver | null} */ let pageObserver = null;
  /** @type {IntersectionObserver | null} */ let thumbObserver = null;
  /** @type {ResizeObserver | null} */ let resizeObserver = null;
  /** @type {Map<string, any>} */ const outlineDest = new Map();
  let ready = false;
  let loadSeq = 0;
  let searchSeq = 0;
  let scrollRaf = 0;
  const search = { query: "", matches: [], current: -1 };

  const dpr = () => Math.min(MAX_DPR, window.devicePixelRatio || 1);

  // ── Open / load ─────────────────────────────────────────────────

  async function loadPath(path) {
    const seq = ++loadSeq;
    showLoading(true);
    let task = null;
    try {
      const blob = await readBlob(path);
      const buf = await blob.arrayBuffer();
      if (seq !== loadSeq) return;
      task = loadDocument(new Uint8Array(buf), {
        onPassword: (update, reason) => askPassword(update, reason, task, seq),
      });
      const newPdf = await task.promise;
      if (seq !== loadSeq) {
        try {
          newPdf.destroy();
        } catch {}
        return;
      }
      await buildDocUI(newPdf, path);
    } catch (err) {
      if (seq !== loadSeq) return;
      console.warn("[viewer] open failed", err);
      const m = /** @type {any} */ (err)?.message;
      showError(m ? `Couldn't open this PDF — ${m}` : "Couldn't open this PDF.");
    } finally {
      if (seq === loadSeq) showLoading(false);
    }
  }

  function askPassword(update, reason, task, seq) {
    if (seq !== loadSeq) return;
    const msg =
      reason === 2
        ? "Incorrect password — try again:"
        : "This document is password-protected. Enter its password:";
    promptDialog(msg, { title: "Password required" }).then((pw) => {
      if (seq !== loadSeq) return;
      if (pw == null) {
        loadSeq++; // abandon this load
        try {
          task?.destroy();
        } catch {}
        showLoading(false);
        showError("This document is password-protected.");
      } else {
        update(pw);
      }
    });
  }

  async function openViaPicker() {
    const path = await pickPath({ title: "Open PDF", mode: "file", okLabel: "Open" });
    if (!path) return;
    const st = await stat(path).catch(() => null);
    const isPdf =
      st && (st.mime === "application/pdf" || /\.pdf$/i.test(st.origName || st.name || path));
    if (!isPdf) {
      await alertDialog("That file isn't a PDF.", { title: "Can't open" });
      return;
    }
    loadPath(path);
  }

  async function buildDocUI(newPdf, path) {
    teardownDoc();
    pdf = newPdf;
    numPages = pdf.numPages;
    baseDims = await computeBaseDims(pdf);
    currentPage = 0;
    search.query = "";
    search.matches = [];
    search.current = -1;
    if (searchInputEl) searchInputEl.value = "";
    renderResults();

    setTitle(basename(path));

    if (!pagesEl) return;
    pagesEl.replaceChildren();
    slots = [];
    pageObserver?.disconnect();
    pageObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting)
            ensureRendered(Number(/** @type {HTMLElement} */ (e.target).dataset.index));
        }
      },
      { root: scrollEl, rootMargin: RENDER_MARGIN },
    );

    for (let i = 0; i < numPages; i++) {
      const slot = document.createElement("div");
      slot.className = "viewer-page";
      slot.dataset.index = String(i);
      slot.dataset.state = "";
      pagesEl.appendChild(slot);
      slots.push(slot);
    }

    buildThumbs();
    await buildOutline();

    ready = true;
    applyScale(); // sizes slots, renders the visible range
    if (scrollEl) scrollEl.scrollTop = 0;
    showEmpty(false);
    setCurrentPage(0);
    ui.pageTotalText = `of ${numPages}`;
    slots.forEach((s) => pageObserver?.observe(s));
  }

  async function computeBaseDims(p) {
    const dims = Array.from({ length: p.numPages });
    for (let i = 0; i < p.numPages; i++) {
      const page = await p.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      dims[i] = { w: vp.width, h: vp.height };
    }
    return dims;
  }

  function teardownDoc() {
    renderToken++;
    for (const t of renderTasks.values()) {
      try {
        t.cancel();
      } catch {}
    }
    renderTasks.clear();
    renderPromises.clear();
    pageObserver?.disconnect();
    pageObserver = null;
    thumbObserver?.disconnect();
    thumbObserver = null;
    textContentCache.clear();
    pageTextCache.clear();
    outlineDest.clear();
    if (pdf) {
      try {
        pdf.destroy();
      } catch {}
      pdf = null;
    }
    ready = false;
  }

  // ── Page rendering ──────────────────────────────────────────────

  function sizeSlot(slot, i) {
    const d = baseDims[i];
    if (!d) return;
    slot.style.width = `${Math.round(d.w * scale)}px`;
    slot.style.height = `${Math.round(d.h * scale)}px`;
  }

  function ensureRendered(idx) {
    const slot = slots[idx];
    if (!slot) return Promise.resolve();
    if (slot.dataset.state === "rendered") return Promise.resolve();
    if (renderPromises.has(idx)) return renderPromises.get(idx);
    const p = renderPage(idx).finally(() => renderPromises.delete(idx));
    renderPromises.set(idx, p);
    return p;
  }

  async function renderPage(idx) {
    const slot = slots[idx];
    if (!slot || slot.dataset.state === "rendered" || slot.dataset.state === "rendering") return;
    const token = renderToken;
    slot.dataset.state = "rendering";
    let page;
    try {
      page = await pdf.getPage(idx + 1);
    } catch {
      slot.dataset.state = "";
      return;
    }
    if (token !== renderToken) {
      slot.dataset.state = "";
      return;
    }

    const s = scale;
    const vp = page.getViewport({ scale: s });
    const ratio = dpr();
    const canvas = document.createElement("canvas");
    canvas.className = "viewer-canvas";
    canvas.width = Math.max(1, Math.floor(vp.width * ratio));
    canvas.height = Math.max(1, Math.floor(vp.height * ratio));
    canvas.style.width = `${vp.width}px`;
    canvas.style.height = `${vp.height}px`;
    const ctx = canvas.getContext("2d", { alpha: false });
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
      slot.dataset.state = "";
      if (e && /** @type {any} */ (e).name !== "RenderingCancelledException")
        console.warn("[viewer] render", idx, e);
      return;
    }
    renderTasks.delete(idx);
    if (token !== renderToken) {
      slot.dataset.state = "";
      return;
    }

    const textDiv = document.createElement("div");
    textDiv.className = "textLayer";
    textDiv.style.width = `${vp.width}px`;
    textDiv.style.height = `${vp.height}px`;
    textDiv.style.setProperty("--scale-factor", String(s));
    textDiv.style.setProperty("--total-scale-factor", String(s));
    try {
      const tc = await getTextContentCached(idx, page);
      if (token !== renderToken) {
        slot.dataset.state = "";
        return;
      }
      const tl = new TextLayer(
        /** @type {any} */ ({ textContentSource: tc, container: textDiv, viewport: vp }),
      );
      await tl.render();
    } catch (e) {
      console.warn("[viewer] textlayer", idx, e);
    }

    slot.replaceChildren(canvas, textDiv);
    slot.dataset.state = "rendered";
    if (search.query) applyHighlights(idx);
  }

  function renderVisible() {
    if (!scrollEl) return;
    const root = scrollEl.getBoundingClientRect();
    const margin = root.height;
    for (const slot of slots) {
      const r = slot.getBoundingClientRect();
      if (r.bottom >= root.top - margin && r.top <= root.bottom + margin) {
        ensureRendered(+(/** @type {any} */ (slot.dataset.index)));
      }
    }
  }

  function clearAllRenders() {
    for (const t of renderTasks.values()) {
      try {
        t.cancel();
      } catch {}
    }
    renderTasks.clear();
    renderPromises.clear();
    for (const slot of slots) {
      slot.replaceChildren();
      slot.dataset.state = "";
    }
  }

  async function getTextContentCached(idx, page) {
    if (textContentCache.has(idx)) return textContentCache.get(idx);
    const p = page || (await pdf.getPage(idx + 1));
    const tc = await p.getTextContent();
    textContentCache.set(idx, tc);
    return tc;
  }

  async function pageText(idx) {
    if (pageTextCache.has(idx)) return pageTextCache.get(idx);
    const tc = await getTextContentCached(idx);
    const text = tc.items.map((it) => ("str" in it ? it.str : "")).join("");
    pageTextCache.set(idx, text);
    return text;
  }

  // ── Zoom / fit ──────────────────────────────────────────────────

  function applyScale() {
    if (!ready) return;
    if (fitMode) scale = clampScale(computeFitScale(fitMode));
    renderToken++;
    clearAllRenders();
    for (let i = 0; i < slots.length; i++) sizeSlot(slots[i], i);
    renderVisible();
    syncZoomSelect();
    updateZoomStatus();
  }

  function computeFitScale(mode) {
    const pad = 24;
    const base = baseDims[currentPage] || baseDims[0] || { w: 612, h: 792 };
    if (!scrollEl) return 1;
    const availW = scrollEl.clientWidth - pad;
    let s = availW / base.w;
    if (mode === "page") {
      const availH = scrollEl.clientHeight - pad;
      s = Math.min(s, availH / base.h);
    }
    return s;
  }

  function zoomIn() {
    fitMode = null;
    scale = clampScale(nextZoom(scale, 1));
    applyScale();
  }
  function zoomOut() {
    fitMode = null;
    scale = clampScale(nextZoom(scale, -1));
    applyScale();
  }
  function setScalePreset(s) {
    if (!Number.isFinite(s)) return;
    fitMode = null;
    scale = clampScale(s);
    applyScale();
  }
  function setFit(mode) {
    fitMode = mode;
    applyScale();
  }

  const scheduleFit = debounce(() => {
    if (fitMode && ready) applyScale();
  }, 120);

  function syncZoomSelect() {
    if (!zoomSelectEl) return;
    const opts = [
      { value: "fit-width", label: "Fit width" },
      { value: "fit-page", label: "Fit page" },
    ];
    let cur;
    if (fitMode) {
      cur = `fit-${fitMode}`;
    } else {
      const match = ZOOM_PRESETS.find((p) => Math.abs(p - scale) < 1e-3);
      if (match != null) cur = String(match);
      else {
        opts.push({ value: String(scale), label: formatZoom(scale) });
        cur = String(scale);
      }
    }
    for (const p of ZOOM_PRESETS) opts.push({ value: String(p), label: formatZoom(p) });
    zoomSelectEl.options = opts;
    zoomSelectEl.value = cur;
  }

  function updateZoomStatus() {
    ui.statusZoomText = formatZoom(scale);
  }

  // ── Navigation / current page ───────────────────────────────────

  function goToPage(idx, { behavior = "smooth" } = {}) {
    idx = Math.max(0, Math.min(numPages - 1, idx));
    const slot = slots[idx];
    if (!slot) return;
    slot.scrollIntoView({ behavior: /** @type {ScrollBehavior} */ (behavior), block: "start" });
    setCurrentPage(idx);
  }

  function setCurrentPage(idx) {
    idx = Math.max(0, Math.min(numPages - 1, idx));
    currentPage = idx;
    if (pageInputEl && appRoot && /** @type {any} */ (appRoot).activeElement !== pageInputEl) {
      pageInputEl.value = String(idx + 1);
      ui.pageInputValue = String(idx + 1);
    }
    ui.statusPageText = `Page ${idx + 1} of ${numPages}`;
    updateThumbActive();
  }

  function commitPageInput() {
    if (!pageInputEl) return;
    const n = parsePageInput(pageInputEl.value, numPages);
    if (n == null) {
      pageInputEl.value = String(currentPage + 1);
      return;
    }
    goToPage(n - 1);
  }

  function onScroll() {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      updateCurrentPage();
    });
  }

  function updateCurrentPage() {
    if (!slots.length || !scrollEl) return;
    const root = scrollEl.getBoundingClientRect();
    const mid = root.top + root.height / 2;
    let best = currentPage,
      bestD = Infinity;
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
    if (best !== currentPage) setCurrentPage(best);
  }

  // ── Thumbnails ──────────────────────────────────────────────────

  function buildThumbs() {
    if (!thumbsEl) return;
    thumbsEl.replaceChildren();
    thumbSlots = [];
    thumbObserver?.disconnect();
    thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting)
            renderThumb(Number(/** @type {HTMLElement} */ (e.target).dataset.index));
        }
      },
      { root: thumbsEl, rootMargin: "200% 0px" },
    );

    for (let i = 0; i < numPages; i++) {
      const d = baseDims[i];
      const t = document.createElement("button");
      t.className = "viewer-thumb";
      t.dataset.index = String(i);
      t.dataset.state = "";
      t.style.setProperty("--thumb-h", `${Math.round(THUMB_WIDTH * (d.h / d.w))}px`);
      const holder = document.createElement("span");
      holder.className = "viewer-thumb-canvas";
      const num = document.createElement("span");
      num.className = "viewer-thumb-num";
      num.textContent = String(i + 1);
      t.append(holder, num);
      t.addEventListener("click", () => goToPage(i));
      thumbsEl.appendChild(t);
      thumbSlots.push(t);
      thumbObserver.observe(t);
    }
    updateThumbActive();
  }

  async function renderThumb(idx) {
    const t = thumbSlots[idx];
    if (!t || t.dataset.state) return;
    t.dataset.state = "r";
    let page;
    try {
      page = await pdf.getPage(idx + 1);
    } catch {
      t.dataset.state = "";
      return;
    }
    const d = baseDims[idx];
    const s = THUMB_WIDTH / d.w;
    const vp = page.getViewport({ scale: s });
    const ratio = dpr();
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.floor(vp.width * ratio));
    c.height = Math.max(1, Math.floor(vp.height * ratio));
    const ctx = c.getContext("2d", { alpha: false });
    try {
      await page.render({
        canvasContext: ctx,
        viewport: vp,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      }).promise;
    } catch {
      t.dataset.state = "";
      return;
    }
    const holder = t.querySelector(".viewer-thumb-canvas");
    if (holder) holder.replaceChildren(c);
  }

  function updateThumbActive() {
    for (let i = 0; i < thumbSlots.length; i++) {
      thumbSlots[i].classList.toggle("is-selected", i === currentPage);
    }
    thumbSlots[currentPage]?.scrollIntoView({ block: "nearest" });
  }

  // ── Outline ─────────────────────────────────────────────────────

  async function buildOutline() {
    let outline = null;
    try {
      outline = await pdf.getOutline();
    } catch {}
    outlineDest.clear();
    if (!outline || !outline.length) {
      if (outlineEl) {
        outlineEl.nodes = [];
        outlineEl.hidden = true;
      }
      ui.outlineHidden = true;
      ui.outlineEmptyHidden = false;
      return;
    }
    let id = 0;
    const toNodes = (items) =>
      items.map((it) => {
        const nid = `o${id++}`;
        outlineDest.set(nid, it.dest);
        const node = { id: nid, label: it.title || "Untitled" };
        if (it.items && it.items.length) node.children = toNodes(it.items);
        return node;
      });
    const nodes = toNodes(outline);
    ui.outlineHidden = false;
    ui.outlineEmptyHidden = true;
    if (outlineEl) {
      outlineEl.hidden = false;
      outlineEl.nodes = nodes;
      outlineEl.expanded = new Set(nodes.map((n) => n.id));
    }
  }

  async function onOutlineSelect(e) {
    const dest = outlineDest.get(e.detail.id);
    const pi = await resolveDest(dest);
    if (pi != null) goToPage(pi, { behavior: "auto" });
  }

  async function resolveDest(dest) {
    if (!dest) return null;
    try {
      const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || !explicit[0]) return null;
      return await pdf.getPageIndex(explicit[0]);
    } catch {
      return null;
    }
  }

  // ── Search ──────────────────────────────────────────────────────

  async function runSearch(raw) {
    const query = raw.trim();
    const seq = ++searchSeq;
    search.query = query;
    clearAllHighlights();
    if (!query) {
      search.matches = [];
      search.current = -1;
      renderResults();
      return;
    }
    const matches = [];
    for (let i = 0; i < numPages; i++) {
      const text = await pageText(i);
      if (seq !== searchSeq) return;
      const idxs = findMatches(text, query);
      let occ = 0;
      for (const at of idxs)
        matches.push({ page: i, occ: occ++, snip: snippet(text, at, query.length) });
    }
    if (seq !== searchSeq) return;
    search.matches = matches;
    search.current = matches.length ? 0 : -1;
    renderResults();
    for (const slot of slots)
      if (slot.dataset.state === "rendered")
        applyHighlights(+(/** @type {any} */ (slot.dataset.index)));
    if (search.current >= 0) gotoMatch(0);
  }

  function renderResults() {
    if (!resultsEl) return;
    const { matches, query } = search;
    ui.searchSummaryVisible = !!query;
    if (query) {
      ui.searchSummaryText = matches.length
        ? `${matches.length} match${matches.length === 1 ? "" : "es"}`
        : "No matches";
    }
    ui.searchEmptyVisible = !!(query && matches.length === 0);

    resultsEl.replaceChildren();
    const shown = matches.slice(0, RESULT_CAP);
    shown.forEach((m, k) => {
      const b = document.createElement("button");
      b.className = "viewer-result";
      b.dataset.k = String(k);
      const pageTag = document.createElement("span");
      pageTag.className = "viewer-result-page";
      pageTag.textContent = `p.${m.page + 1}`;
      const text = document.createElement("span");
      text.className = "viewer-result-text";
      text.append(document.createTextNode(m.snip.before));
      const mk = document.createElement("mark");
      mk.textContent = m.snip.match;
      text.append(mk, document.createTextNode(m.snip.after));
      b.append(pageTag, text);
      if (k === search.current) b.classList.add("is-current");
      b.addEventListener("click", () => gotoMatch(k));
      resultsEl.appendChild(b);
    });
    if (matches.length > RESULT_CAP) {
      const more = document.createElement("div");
      more.className = "viewer-result-more";
      more.textContent = `+ ${matches.length - RESULT_CAP} more`;
      resultsEl.appendChild(more);
    }
  }

  function markCurrentResult() {
    if (!resultsEl) return;
    for (const b of resultsEl.querySelectorAll(".viewer-result")) {
      b.classList.toggle("is-current", Number(/** @type {any} */ (b).dataset.k) === search.current);
    }
  }

  async function gotoMatch(k) {
    const { matches } = search;
    if (!matches.length) return;
    k = ((k % matches.length) + matches.length) % matches.length;
    const prev = search.current;
    search.current = k;
    markCurrentResult();
    const m = matches[k];
    if (prev >= 0 && matches[prev] && matches[prev].page !== m.page)
      applyHighlights(matches[prev].page);
    goToPage(m.page, { behavior: "auto" });
    await ensureRendered(m.page);
    applyHighlights(m.page);
    const cur = slots[m.page]?.querySelector(".viewer-hit.is-current");
    if (cur) /** @type {HTMLElement} */ (cur).scrollIntoView({ block: "center" });
    resultsEl
      ?.querySelector(`.viewer-result[data-k="${k}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }

  // Highlighting: wrap each query occurrence in the rendered text layer in
  // a <mark>. Walks the layer's text nodes so it works regardless of how
  // pdf.js split spans; wraps last-to-first so earlier offsets stay valid.
  function clearMarks(layer) {
    for (const m of layer.querySelectorAll("mark.viewer-hit")) {
      const p = m.parentNode;
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      p.removeChild(m);
    }
    layer.normalize();
  }

  function clearAllHighlights() {
    for (const slot of slots) {
      if (slot.dataset.state === "rendered") {
        const l = slot.querySelector(".textLayer");
        if (l) clearMarks(l);
      }
    }
  }

  function applyHighlights(pageIdx) {
    const slot = slots[pageIdx];
    if (!slot || slot.dataset.state !== "rendered") return;
    const layer = slot.querySelector(".textLayer");
    if (!layer) return;
    clearMarks(layer);
    if (!search.query) return;
    const marks = wrapAll(layer, search.query);
    const cm = search.current >= 0 ? search.matches[search.current] : null;
    if (cm && cm.page === pageIdx && marks[cm.occ]) marks[cm.occ].classList.add("is-current");
  }

  function wrapAll(layer, query) {
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let full = "";
    let n;
    while ((n = walker.nextNode())) {
      nodes.push({ node: n, start: full.length });
      full += n.nodeValue;
    }
    const offs = findMatches(full, query);
    const qlen = query.length;
    const marks = Array.from({ length: offs.length });
    for (let r = offs.length - 1; r >= 0; r--) {
      const mark = wrapRange(nodes, offs[r], offs[r] + qlen);
      if (mark) {
        mark.className = "viewer-hit";
        marks[r] = mark;
      }
    }
    return marks;
  }

  function locate(nodes, pos) {
    for (const it of nodes) {
      if (pos <= it.start + it.node.nodeValue.length)
        return { node: it.node, offset: pos - it.start };
    }
    const last = nodes[nodes.length - 1];
    return last ? { node: last.node, offset: last.node.nodeValue.length } : null;
  }

  function wrapRange(nodes, s, e) {
    const a = locate(nodes, s),
      b = locate(nodes, e);
    if (!a || !b) return null;
    const range = document.createRange();
    try {
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
    } catch {
      return null;
    }
    const mark = document.createElement("mark");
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

  // ── Panels / chrome ─────────────────────────────────────────────

  function toggleSidebar() {
    ui.sidebarCollapsed = !ui.sidebarCollapsed;
  }

  function switchPanel(val) {
    ui.activePanel = val;
    if (val === "search") setTimeout(() => searchInputEl?.focus(), 0);
  }

  function openFind() {
    ui.sidebarCollapsed = false;
    if (tabsEl) tabsEl.value = "search";
    switchPanel("search");
  }

  function showLoading(on) {
    ui.loading = on;
    if (on) ui.emptyVisible = false;
  }

  function showEmpty(on) {
    ui.emptyVisible = on;
  }

  function showError(msg) {
    ui.emptyMsg = msg;
    showEmpty(true);
  }

  function setTitle(name) {
    if (win) /** @type {any} */ (win).setTitle?.(name);
  }

  // Expose entry points so the wrapped create() can route show(path) +
  // openFile(entry) into this live instance.
  _exposedApi = { loadPath };

  // ── Lifecycle ──────────────────────────────────────────────────

  onCleanup(() => {
    teardownDoc();
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (scrollRaf) cancelAnimationFrame(scrollRaf);
    _exposedApi = {};
  });

  useKeyHandler((e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === "f" || e.key === "F")) {
      openFind();
      return true;
    }
    if (e.altKey) return false;
    if (e.metaKey || e.ctrlKey) {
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
        goToPage(currentPage + 1);
        return true;
      case "ArrowLeft":
      case "PageUp":
        goToPage(currentPage - 1);
        return true;
      case "Home":
        goToPage(0);
        return true;
      case "End":
        goToPage(numPages - 1);
        return true;
    }
    return false;
  });

  const onSearchInput = debounce((v) => {
    runSearch(typeof v === "string" ? v : (searchInputEl?.value ?? ""));
  }, 200);

  // ── Tree ────────────────────────────────────────────────────────

  return VStack(
    {
      className: "viewer-body",
      style: { height: "100%" },
    },
    // Root capture — used by setCurrentPage for activeElement check
    // (root.activeElement, not document.activeElement, since we're in
    // a shadow root).
    h(
      "div",
      {
        style: { display: "contents" },
        ref: (el) => {
          appRoot = /** @type {any} */ (el).getRootNode?.() || el;
        },
      },
      // ── Toolbar ──────────────────────────────────────────
      h(
        "cb-toolbar",
        { class: "viewer-toolbar" },
        h(
          "button",
          {
            class: "viewer-btn viewer-sidebar-toggle",
            onClick: toggleSidebar,
            ref: (el) => tooltip(el, "Show / hide panel"),
          },
          h("span", { class: "px-icon px-list-box" }),
        ),
        h("span", { class: "viewer-divider" }),
        h(
          "button",
          {
            class: "viewer-btn viewer-prev",
            onClick: () => goToPage(currentPage - 1),
            ref: (el) => tooltip(el, "Previous page (↑)"),
          },
          h("span", { class: "px-icon px-chevron-up" }),
        ),
        TextField({
          className: "viewer-page-input",
          autocomplete: "off",
          spellcheck: false,
          ariaLabel: "Page number",
          ref: (el) => {
            pageInputEl = el;
            tooltip(el, "Page number");
            el.value = ui.pageInputValue;
            el.setAttribute("inputmode", "numeric");
            el.addEventListener("keydown", (e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitPageInput();
                el.blur();
              }
            });
            el.addEventListener("blur", () => {
              el.value = String(currentPage + 1);
            });
          },
        }),
        h("span", { class: "viewer-page-total" }, () => ui.pageTotalText),
        h(
          "button",
          {
            class: "viewer-btn viewer-next",
            onClick: () => goToPage(currentPage + 1),
            ref: (el) => tooltip(el, "Next page (↓)"),
          },
          h("span", { class: "px-icon px-chevron-down" }),
        ),
        h("span", { class: "viewer-divider" }),
        h(
          "button",
          {
            class: "viewer-btn viewer-zoom-out",
            onClick: zoomOut,
            ref: (el) => tooltip(el, "Zoom out (−)"),
          },
          h("span", { class: "px-icon px-minus" }),
        ),
        h("cb-select", {
          class: "viewer-zoom-select",
          ref: (el) => {
            zoomSelectEl = el;
            tooltip(el, "Zoom");
            el.addEventListener("change", (e) => {
              const val =
                /** @type {any} */ (e).detail?.value ?? /** @type {any} */ (el).value;
              if (val === "fit-width") setFit("width");
              else if (val === "fit-page") setFit("page");
              else setScalePreset(parseFloat(val));
            });
            syncZoomSelect();
          },
        }),
        h(
          "button",
          {
            class: "viewer-btn viewer-zoom-in",
            onClick: zoomIn,
            ref: (el) => tooltip(el, "Zoom in (+)"),
          },
          h("span", { class: "px-icon px-plus" }),
        ),
        h("span", { class: "viewer-spacer" }),
        h(
          "button",
          {
            class: "viewer-btn viewer-find-btn",
            onClick: openFind,
            ref: (el) => tooltip(el, "Find (Ctrl/⌘+F)"),
          },
          h("span", { class: "px-icon px-search" }),
        ),
      ),
      // ── Main split: sidebar + scroll area ────────────────
      HStack(
        { className: "viewer-main" },
        h(
          "aside",
          {
            class: () => "viewer-sidebar" + (ui.sidebarCollapsed ? " is-collapsed" : ""),
          },
          h(
            "cb-tabs",
            {
              class: "viewer-tabs",
              variant: "subtle",
              ref: (el) => {
                tabsEl = el;
                el.addEventListener("tab-change", (e) => switchPanel(/** @type {any} */ (e).detail.value));
              },
            },
            h("cb-tab", { value: "thumbs", active: "" }, "Pages"),
            h("cb-tab", { value: "outline" }, "Contents"),
            h("cb-tab", { value: "search" }, "Find"),
          ),
          h(
            "div",
            { class: "viewer-panels" },
            h(
              "div",
              {
                class: "viewer-panel viewer-panel-thumbs",
                "data-panel": "thumbs",
                hidden: () => ui.activePanel !== "thumbs",
              },
              h("div", {
                class: "viewer-thumbs",
                ref: (el) => {
                  thumbsEl = el;
                },
              }),
            ),
            h(
              "div",
              {
                class: "viewer-panel viewer-panel-outline",
                "data-panel": "outline",
                hidden: () => ui.activePanel !== "outline",
              },
              h("cb-tree", {
                class: "viewer-outline",
                hidden: () => ui.outlineHidden,
                ref: (el) => {
                  outlineEl = el;
                  el.addEventListener("tree-select", onOutlineSelect);
                },
              }),
              h(
                "cb-empty",
                {
                  class: "viewer-outline-empty",
                  hidden: () => ui.outlineEmptyHidden,
                },
                "No contents in this document",
              ),
            ),
            h(
              "div",
              {
                class: "viewer-panel viewer-panel-search",
                "data-panel": "search",
                hidden: () => ui.activePanel !== "search",
              },
              h(
                "div",
                { class: "viewer-search-bar" },
                TextField({
                  className: "viewer-search-input",
                  placeholder: "Find in document…",
                  autocomplete: "off",
                  spellcheck: false,
                  ariaLabel: "Find in document",
                  onInput: onSearchInput,
                  ref: (el) => {
                    searchInputEl = el;
                    el.addEventListener("keydown", (e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (search.matches.length)
                          gotoMatch(search.current + (e.shiftKey ? -1 : 1));
                      }
                    });
                  },
                }),
              ),
              h(
                "div",
                {
                  class: "viewer-search-summary",
                  hidden: () => !ui.searchSummaryVisible,
                },
                () => ui.searchSummaryText,
              ),
              h("div", {
                class: "viewer-results",
                ref: (el) => {
                  resultsEl = el;
                },
              }),
              h(
                "cb-empty",
                {
                  class: "viewer-search-empty",
                  hidden: () => !ui.searchEmptyVisible,
                },
                "No matches",
              ),
            ),
          ),
        ),
        h(
          "div",
          {
            class: "viewer-scroll",
            ref: (el) => {
              scrollEl = el;
              el.addEventListener("scroll", onScroll, { passive: true });
              resizeObserver = new ResizeObserver(() => scheduleFit());
              resizeObserver.observe(el);
            },
          },
          h("div", {
            class: "viewer-pages",
            ref: (el) => {
              pagesEl = el;
            },
          }),
          h(
            "div",
            {
              class: "viewer-overlay viewer-empty",
              hidden: () => !ui.emptyVisible,
            },
            h("p", { class: "viewer-empty-msg" }, () => ui.emptyMsg),
            h(
              "button",
              {
                class: "viewer-open-btn",
                onClick: openViaPicker,
              },
              "Open PDF…",
            ),
          ),
          h(
            "div",
            {
              class: "viewer-overlay viewer-loading",
              hidden: () => !ui.loading,
            },
            h("progress", { class: "viewer-progress" }),
            h("p", { class: "viewer-loading-msg" }, "Opening…"),
          ),
        ),
      ),
      // ── Status bar ───────────────────────────────────────
      h(
        "cb-statusbar",
        { class: "viewer-status" },
        h("span", { class: "viewer-status-page cb-selectable" }, () => ui.statusPageText),
        h("span", { class: "viewer-spacer" }),
        h("span", { class: "viewer-status-zoom cb-selectable" }, () => ui.statusZoomText),
      ),
    ),
  );
}

const factory = defineApp({
  id: "viewer",
  title: "Viewer",
  size: [880, 680],
  minWidth: 480,
  minHeight: 360,
  noResize: false,
  noMaximize: false,
  styles: [styleSheet],
  component: Viewer,
});

// Wrap defineApp's create() so show(path) and openFile(entry) route
// through to the live closure. defineApp.show() takes no args; flick
// uses the same pattern (see js/apps/flick/index.js).
export function create() {
  const inst = factory.create();
  const origShow = inst.show;
  return {
    ...inst,
    show: async (path) => {
      await origShow();
      if (path) _exposedApi.loadPath?.(path);
    },
    openFile: async (entry) => {
      await origShow();
      if (entry?.path) _exposedApi.loadPath?.(entry.path);
    },
  };
}
