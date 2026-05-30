// Viewer — a PDF document viewer. Continuous vertical scroll of lazily
// rendered pages (IntersectionObserver-driven), with a collapsible side
// panel offering page thumbnails, the document outline, and find-in-
// document. Read-only, single-window: opening another PDF retargets the
// one window (Flick's model). pdf.js lives behind pdf-engine.js; pure
// zoom/search math lives in viewer-util.js.

import { importCss } from "../../css-import.js";
import { tooltip } from "../../tooltip.js";
// Adopted into this window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated, so the page's
// CSS can't leak in and ours can't leak out. Tokens/cursor vars still inherit
// through the boundary. Kept as a promise; resolveAppSheets awaits it.
const styleSheet = importCss(import.meta.url, "./style.css");

import { getSingletonWindow } from "../../app-mount.js";
import { defineLegacyApp } from "pc-ui";
import { loadTemplate } from "../../template-loader.js";
import { readBlob, stat } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { alertDialog, promptDialog } from "../../dialog.js";
import { isTextInput } from "../../keyboard.js";
import { loadDocument, TextLayer } from "./pdf-engine.js";
import {
  clampScale,
  nextZoom,
  parsePageInput,
  findMatches,
  snippet,
  formatZoom,
} from "./viewer-util.js";

const APP_ID = "viewer";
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

export function create() {
  const v = {
    els: null,
    ready: false,
    pdf: null,
    numPages: 0,
    baseDims: [],
    slots: [],
    thumbSlots: [],
    scale: 1,
    fitMode: "width", // 'width' | 'page' | null (explicit %)
    currentPage: 0,
    renderToken: 0,
    renderTasks: new Map(),
    renderPromises: new Map(),
    textContentCache: new Map(),
    pageTextCache: new Map(),
    pageObserver: null,
    thumbObserver: null,
    resizeObserver: null,
    outlineDest: new Map(),
    title: "Viewer",
    loadSeq: 0,
    searchSeq: 0,
    scrollRaf: 0,
    search: { query: "", matches: [], current: -1 },
  };

  const dpr = () => Math.min(MAX_DPR, window.devicePixelRatio || 1);
  const win = () => getSingletonWindow(APP_ID);

  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  // Mount via the defineLegacyApp adapter — the legacy body/setup pair
  // stays the same shape, just routed through pc-ui's Solid root +
  // shadow-root isolation pipeline.
  const _legacy = defineLegacyApp({
    id: APP_ID,
    title: "Viewer",
    singleton: true,
    width: 880,
    height: 680,
    minWidth: 480,
    minHeight: 360,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/viewer/template.html", "tpl-viewer"),
    setup: wireUp,
  });
  const _base = _legacy.create();

  async function show(path) {
    await _base.show();
    if (path) loadPath(path);
  }

  function hide() {
    _base.hide();
  }

  function openFile(entry) {
    return show(entry?.path);
  }

  function onQuit() {
    teardownDoc();
    v.resizeObserver?.disconnect();
    v.resizeObserver = null;
  }

  // ── Setup / wiring ──────────────────────────────────────────────

  function wireUp(w, root) {
    const q = (s) => root.querySelector(s);
    v.els = {
      win: w,
      root,
      scroll: q(".viewer-scroll"),
      pages: q(".viewer-pages"),
      sidebar: q(".viewer-sidebar"),
      tabs: q(".viewer-tabs"),
      panels: root.querySelectorAll(".viewer-panel"),
      thumbs: q(".viewer-thumbs"),
      outline: q(".viewer-outline"),
      outlineEmpty: q(".viewer-outline-empty"),
      searchInput: q(".viewer-search-input"),
      searchSummary: q(".viewer-search-summary"),
      results: q(".viewer-results"),
      searchEmpty: q(".viewer-search-empty"),
      pageInput: q(".viewer-page-input"),
      pageTotal: q(".viewer-page-total"),
      zoomSelect: q(".viewer-zoom-select"),
      statusPage: q(".viewer-status-page"),
      statusZoom: q(".viewer-status-zoom"),
      empty: q(".viewer-empty"),
      emptyMsg: q(".viewer-empty-msg"),
      loading: q(".viewer-loading"),
    };

    const sidebarToggle = q(".viewer-sidebar-toggle");
    const prevBtn = q(".viewer-prev");
    const nextBtn = q(".viewer-next");
    const zoomOutBtn = q(".viewer-zoom-out");
    const zoomInBtn = q(".viewer-zoom-in");
    const findBtn = q(".viewer-find-btn");
    sidebarToggle.addEventListener("click", toggleSidebar);
    prevBtn.addEventListener("click", () => goToPage(v.currentPage - 1));
    nextBtn.addEventListener("click", () => goToPage(v.currentPage + 1));
    zoomOutBtn.addEventListener("click", zoomOut);
    zoomInBtn.addEventListener("click", zoomIn);
    findBtn.addEventListener("click", openFind);
    q(".viewer-open-btn").addEventListener("click", openViaPicker);

    // Tooltips: the global data-tooltip scraper can't see into the shadow
    // root (pointer events retarget to the host), so wire each per-element.
    tooltip(sidebarToggle, "Show / hide panel");
    tooltip(prevBtn, "Previous page (↑)");
    tooltip(v.els.pageInput, "Page number");
    tooltip(nextBtn, "Next page (↓)");
    tooltip(zoomOutBtn, "Zoom out (−)");
    tooltip(v.els.zoomSelect, "Zoom");
    tooltip(zoomInBtn, "Zoom in (+)");
    tooltip(findBtn, "Find (Ctrl/⌘+F)");

    v.els.pageInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitPageInput();
        v.els.pageInput.blur();
      }
    });
    v.els.pageInput.addEventListener("blur", () => {
      v.els.pageInput.value = String(v.currentPage + 1);
    });

    v.els.zoomSelect.addEventListener("change", (e) => {
      const val = e.detail?.value ?? v.els.zoomSelect.value;
      if (val === "fit-width") setFit("width");
      else if (val === "fit-page") setFit("page");
      else setScalePreset(parseFloat(val));
    });

    v.els.tabs.addEventListener("tab-change", (e) => switchPanel(e.detail.value));
    v.els.outline.addEventListener("tree-select", onOutlineSelect);

    const onSearchInput = debounce(() => runSearch(v.els.searchInput.value), 200);
    v.els.searchInput.addEventListener("input", onSearchInput);
    v.els.searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (v.search.matches.length) gotoMatch(v.search.current + (e.shiftKey ? -1 : 1));
      }
    });

    v.els.scroll.addEventListener("scroll", onScroll, { passive: true });
    v.resizeObserver = new ResizeObserver(() => scheduleFit());
    v.resizeObserver.observe(v.els.scroll);

    w.setKeyHandler(onKey);
    syncZoomSelect();
  }

  // ── Open / load ─────────────────────────────────────────────────

  async function loadPath(path) {
    if (!v.els) return;
    const seq = ++v.loadSeq;
    showLoading(true);
    let task = null;
    try {
      const blob = await readBlob(path);
      const buf = await blob.arrayBuffer();
      if (seq !== v.loadSeq) return;
      task = loadDocument(new Uint8Array(buf), {
        onPassword: (update, reason) => askPassword(update, reason, task, seq),
      });
      const pdf = await task.promise;
      if (seq !== v.loadSeq) {
        try {
          pdf.destroy();
        } catch {}
        return;
      }
      await buildDocUI(pdf, path);
    } catch (err) {
      if (seq !== v.loadSeq) return;
      console.warn("[viewer] open failed", err);
      showError(
        err?.message ? `Couldn’t open this PDF — ${err.message}` : "Couldn’t open this PDF.",
      );
    } finally {
      if (seq === v.loadSeq) showLoading(false);
    }
  }

  function askPassword(update, reason, task, seq) {
    if (seq !== v.loadSeq) return;
    const msg =
      reason === 2
        ? "Incorrect password — try again:"
        : "This document is password-protected. Enter its password:";
    promptDialog(msg, { title: "Password required" }).then((pw) => {
      if (seq !== v.loadSeq) return;
      if (pw == null) {
        v.loadSeq++; // abandon this load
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
      await alertDialog("That file isn’t a PDF.", { title: "Can’t open" });
      return;
    }
    loadPath(path);
  }

  async function buildDocUI(pdf, path) {
    teardownDoc();
    v.pdf = pdf;
    v.numPages = pdf.numPages;
    v.baseDims = await computeBaseDims(pdf);
    v.currentPage = 0;
    v.search = { query: "", matches: [], current: -1 };
    if (v.els.searchInput) v.els.searchInput.value = "";
    renderResults();

    setTitle(basename(path));

    v.els.pages.replaceChildren();
    v.slots = [];
    v.pageObserver?.disconnect();
    v.pageObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting)
            ensureRendered(Number(/** @type {HTMLElement} */ (e.target).dataset.index));
        }
      },
      { root: v.els.scroll, rootMargin: RENDER_MARGIN },
    );

    for (let i = 0; i < v.numPages; i++) {
      const slot = document.createElement("div");
      slot.className = "viewer-page";
      slot.dataset.index = String(i);
      slot.dataset.state = "";
      v.els.pages.appendChild(slot);
      v.slots.push(slot);
    }

    buildThumbs();
    await buildOutline();

    v.ready = true;
    applyScale(); // sizes slots, renders the visible range
    v.els.scroll.scrollTop = 0;
    showEmpty(false);
    setCurrentPage(0);
    v.els.pageTotal.textContent = `of ${v.numPages}`;
    v.slots.forEach((s) => v.pageObserver.observe(s));
  }

  async function computeBaseDims(pdf) {
    const dims = Array.from({ length: pdf.numPages });
    for (let i = 0; i < pdf.numPages; i++) {
      const page = await pdf.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      dims[i] = { w: vp.width, h: vp.height };
    }
    return dims;
  }

  function teardownDoc() {
    v.renderToken++;
    for (const t of v.renderTasks.values()) {
      try {
        t.cancel();
      } catch {}
    }
    v.renderTasks.clear();
    v.renderPromises.clear();
    v.pageObserver?.disconnect();
    v.pageObserver = null;
    v.thumbObserver?.disconnect();
    v.thumbObserver = null;
    v.textContentCache.clear();
    v.pageTextCache.clear();
    v.outlineDest.clear();
    if (v.pdf) {
      try {
        v.pdf.destroy();
      } catch {}
      v.pdf = null;
    }
    v.ready = false;
  }

  // ── Page rendering ──────────────────────────────────────────────

  function sizeSlot(slot, i) {
    const d = v.baseDims[i];
    if (!d) return;
    slot.style.width = `${Math.round(d.w * v.scale)}px`;
    slot.style.height = `${Math.round(d.h * v.scale)}px`;
  }

  function ensureRendered(idx) {
    const slot = v.slots[idx];
    if (!slot) return Promise.resolve();
    if (slot.dataset.state === "rendered") return Promise.resolve();
    if (v.renderPromises.has(idx)) return v.renderPromises.get(idx);
    const p = renderPage(idx).finally(() => v.renderPromises.delete(idx));
    v.renderPromises.set(idx, p);
    return p;
  }

  async function renderPage(idx) {
    const slot = v.slots[idx];
    if (!slot || slot.dataset.state === "rendered" || slot.dataset.state === "rendering") return;
    const token = v.renderToken;
    slot.dataset.state = "rendering";
    let page;
    try {
      page = await v.pdf.getPage(idx + 1);
    } catch {
      slot.dataset.state = "";
      return;
    }
    if (token !== v.renderToken) {
      slot.dataset.state = "";
      return;
    }

    const scale = v.scale;
    const vp = page.getViewport({ scale });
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
    v.renderTasks.set(idx, task);
    try {
      await task.promise;
    } catch (e) {
      v.renderTasks.delete(idx);
      slot.dataset.state = "";
      if (e && e.name !== "RenderingCancelledException") console.warn("[viewer] render", idx, e);
      return;
    }
    v.renderTasks.delete(idx);
    if (token !== v.renderToken) {
      slot.dataset.state = "";
      return;
    }

    const textDiv = document.createElement("div");
    textDiv.className = "textLayer";
    textDiv.style.width = `${vp.width}px`;
    textDiv.style.height = `${vp.height}px`;
    textDiv.style.setProperty("--scale-factor", String(scale));
    textDiv.style.setProperty("--total-scale-factor", String(scale));
    try {
      const tc = await getTextContentCached(idx, page);
      if (token !== v.renderToken) {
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
    if (v.search.query) applyHighlights(idx);
  }

  function renderVisible() {
    if (!v.els) return;
    const root = v.els.scroll.getBoundingClientRect();
    const margin = root.height;
    for (const slot of v.slots) {
      const r = slot.getBoundingClientRect();
      if (r.bottom >= root.top - margin && r.top <= root.bottom + margin) {
        ensureRendered(+slot.dataset.index);
      }
    }
  }

  function clearAllRenders() {
    for (const t of v.renderTasks.values()) {
      try {
        t.cancel();
      } catch {}
    }
    v.renderTasks.clear();
    v.renderPromises.clear();
    for (const slot of v.slots) {
      slot.replaceChildren();
      slot.dataset.state = "";
    }
  }

  async function getTextContentCached(idx, page) {
    if (v.textContentCache.has(idx)) return v.textContentCache.get(idx);
    const p = page || (await v.pdf.getPage(idx + 1));
    const tc = await p.getTextContent();
    v.textContentCache.set(idx, tc);
    return tc;
  }

  async function pageText(idx) {
    if (v.pageTextCache.has(idx)) return v.pageTextCache.get(idx);
    const tc = await getTextContentCached(idx);
    const text = tc.items.map((it) => ("str" in it ? it.str : "")).join("");
    v.pageTextCache.set(idx, text);
    return text;
  }

  // ── Zoom / fit ──────────────────────────────────────────────────

  function applyScale() {
    if (!v.ready) return;
    if (v.fitMode) v.scale = clampScale(computeFitScale(v.fitMode));
    v.renderToken++;
    clearAllRenders();
    for (let i = 0; i < v.slots.length; i++) sizeSlot(v.slots[i], i);
    renderVisible();
    syncZoomSelect();
    updateZoomStatus();
  }

  function computeFitScale(mode) {
    const pad = 24;
    const base = v.baseDims[v.currentPage] || v.baseDims[0] || { w: 612, h: 792 };
    const availW = v.els.scroll.clientWidth - pad;
    let s = availW / base.w;
    if (mode === "page") {
      const availH = v.els.scroll.clientHeight - pad;
      s = Math.min(s, availH / base.h);
    }
    return s;
  }

  function zoomIn() {
    v.fitMode = null;
    v.scale = clampScale(nextZoom(v.scale, 1));
    applyScale();
  }
  function zoomOut() {
    v.fitMode = null;
    v.scale = clampScale(nextZoom(v.scale, -1));
    applyScale();
  }
  function setScalePreset(s) {
    if (!Number.isFinite(s)) return;
    v.fitMode = null;
    v.scale = clampScale(s);
    applyScale();
  }
  function setFit(mode) {
    v.fitMode = mode;
    applyScale();
  }

  const scheduleFit = debounce(() => {
    if (v.fitMode && v.ready) applyScale();
  }, 120);

  function syncZoomSelect() {
    const opts = [
      { value: "fit-width", label: "Fit width" },
      { value: "fit-page", label: "Fit page" },
    ];
    let cur;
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
    v.els.zoomSelect.options = opts;
    v.els.zoomSelect.value = cur;
  }

  function updateZoomStatus() {
    if (v.els) v.els.statusZoom.textContent = formatZoom(v.scale);
  }

  // ── Navigation / current page ───────────────────────────────────

  function goToPage(idx, { behavior = "smooth" } = {}) {
    idx = Math.max(0, Math.min(v.numPages - 1, idx));
    const slot = v.slots[idx];
    if (!slot) return;
    slot.scrollIntoView({ behavior, block: "start" });
    setCurrentPage(idx);
  }

  function setCurrentPage(idx) {
    idx = Math.max(0, Math.min(v.numPages - 1, idx));
    v.currentPage = idx;
    if (!v.els) return;
    if (v.els.root.activeElement !== v.els.pageInput) v.els.pageInput.value = String(idx + 1);
    v.els.statusPage.textContent = `Page ${idx + 1} of ${v.numPages}`;
    updateThumbActive();
  }

  function commitPageInput() {
    const n = parsePageInput(v.els.pageInput.value, v.numPages);
    if (n == null) {
      v.els.pageInput.value = String(v.currentPage + 1);
      return;
    }
    goToPage(n - 1);
  }

  function onScroll() {
    if (v.scrollRaf) return;
    v.scrollRaf = requestAnimationFrame(() => {
      v.scrollRaf = 0;
      updateCurrentPage();
    });
  }

  function updateCurrentPage() {
    if (!v.slots.length) return;
    const root = v.els.scroll.getBoundingClientRect();
    const mid = root.top + root.height / 2;
    let best = v.currentPage,
      bestD = Infinity;
    for (let i = 0; i < v.slots.length; i++) {
      const r = v.slots[i].getBoundingClientRect();
      const c = r.top + r.height / 2;
      const d = Math.abs(c - mid);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
      if (r.top > root.bottom) break;
    }
    if (best !== v.currentPage) setCurrentPage(best);
  }

  // ── Thumbnails ──────────────────────────────────────────────────

  function buildThumbs() {
    const wrap = v.els.thumbs;
    wrap.replaceChildren();
    v.thumbSlots = [];
    v.thumbObserver?.disconnect();
    v.thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting)
            renderThumb(Number(/** @type {HTMLElement} */ (e.target).dataset.index));
        }
      },
      { root: wrap, rootMargin: "200% 0px" },
    );

    for (let i = 0; i < v.numPages; i++) {
      const d = v.baseDims[i];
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
      wrap.appendChild(t);
      v.thumbSlots.push(t);
      v.thumbObserver.observe(t);
    }
    updateThumbActive();
  }

  async function renderThumb(idx) {
    const t = v.thumbSlots[idx];
    if (!t || t.dataset.state) return;
    t.dataset.state = "r";
    let page;
    try {
      page = await v.pdf.getPage(idx + 1);
    } catch {
      t.dataset.state = "";
      return;
    }
    const d = v.baseDims[idx];
    const scale = THUMB_WIDTH / d.w;
    const vp = page.getViewport({ scale });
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
    t.querySelector(".viewer-thumb-canvas").replaceChildren(c);
  }

  function updateThumbActive() {
    for (let i = 0; i < v.thumbSlots.length; i++) {
      v.thumbSlots[i].classList.toggle("is-selected", i === v.currentPage);
    }
    v.thumbSlots[v.currentPage]?.scrollIntoView({ block: "nearest" });
  }

  // ── Outline ─────────────────────────────────────────────────────

  async function buildOutline() {
    let outline = null;
    try {
      outline = await v.pdf.getOutline();
    } catch {}
    v.outlineDest.clear();
    if (!outline || !outline.length) {
      v.els.outline.nodes = [];
      v.els.outline.hidden = true;
      v.els.outlineEmpty.hidden = false;
      return;
    }
    let id = 0;
    const toNodes = (items) =>
      items.map((it) => {
        const nid = `o${id++}`;
        v.outlineDest.set(nid, it.dest);
        const node = { id: nid, label: it.title || "Untitled" };
        if (it.items && it.items.length) node.children = toNodes(it.items);
        return node;
      });
    const nodes = toNodes(outline);
    v.els.outline.hidden = false;
    v.els.outlineEmpty.hidden = true;
    v.els.outline.nodes = nodes;
    v.els.outline.expanded = new Set(nodes.map((n) => n.id));
  }

  async function onOutlineSelect(e) {
    const dest = v.outlineDest.get(e.detail.id);
    const pi = await resolveDest(dest);
    if (pi != null) goToPage(pi, { behavior: "auto" });
  }

  async function resolveDest(dest) {
    if (!dest) return null;
    try {
      const explicit = typeof dest === "string" ? await v.pdf.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || !explicit[0]) return null;
      return await v.pdf.getPageIndex(explicit[0]);
    } catch {
      return null;
    }
  }

  // ── Search ──────────────────────────────────────────────────────

  async function runSearch(raw) {
    const query = raw.trim();
    const seq = ++v.searchSeq;
    v.search.query = query;
    clearAllHighlights();
    if (!query) {
      v.search.matches = [];
      v.search.current = -1;
      renderResults();
      return;
    }
    const matches = [];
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
    for (const slot of v.slots)
      if (slot.dataset.state === "rendered") applyHighlights(+slot.dataset.index);
    if (v.search.current >= 0) gotoMatch(0);
  }

  function renderResults() {
    if (!v.els) return;
    const { matches, query } = v.search;
    v.els.searchSummary.hidden = !query;
    if (query) {
      v.els.searchSummary.textContent = matches.length
        ? `${matches.length} match${matches.length === 1 ? "" : "es"}`
        : "No matches";
    }
    v.els.searchEmpty.hidden = !(query && matches.length === 0);

    const list = v.els.results;
    list.replaceChildren();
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
      if (k === v.search.current) b.classList.add("is-current");
      b.addEventListener("click", () => gotoMatch(k));
      list.appendChild(b);
    });
    if (matches.length > RESULT_CAP) {
      const more = document.createElement("div");
      more.className = "viewer-result-more";
      more.textContent = `+ ${matches.length - RESULT_CAP} more`;
      list.appendChild(more);
    }
  }

  function markCurrentResult() {
    for (const b of v.els.results.querySelectorAll(".viewer-result")) {
      b.classList.toggle("is-current", Number(b.dataset.k) === v.search.current);
    }
  }

  async function gotoMatch(k) {
    const { matches } = v.search;
    if (!matches.length) return;
    k = ((k % matches.length) + matches.length) % matches.length;
    const prev = v.search.current;
    v.search.current = k;
    markCurrentResult();
    const m = matches[k];
    if (prev >= 0 && matches[prev] && matches[prev].page !== m.page)
      applyHighlights(matches[prev].page);
    goToPage(m.page, { behavior: "auto" });
    await ensureRendered(m.page);
    applyHighlights(m.page);
    const cur = v.slots[m.page]?.querySelector(".viewer-hit.is-current");
    if (cur) cur.scrollIntoView({ block: "center" });
    v.els.results
      .querySelector(`.viewer-result[data-k="${k}"]`)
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
    for (const slot of v.slots) {
      if (slot.dataset.state === "rendered") {
        const l = slot.querySelector(".textLayer");
        if (l) clearMarks(l);
      }
    }
  }

  function applyHighlights(pageIdx) {
    const slot = v.slots[pageIdx];
    if (!slot || slot.dataset.state !== "rendered") return;
    const layer = slot.querySelector(".textLayer");
    if (!layer) return;
    clearMarks(layer);
    if (!v.search.query) return;
    const marks = wrapAll(layer, v.search.query);
    const cm = v.search.current >= 0 ? v.search.matches[v.search.current] : null;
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
    v.els.sidebar.classList.toggle("is-collapsed");
  }

  function switchPanel(val) {
    for (const p of v.els.panels) p.hidden = p.dataset.panel !== val;
    if (val === "search") setTimeout(() => v.els.searchInput.focus(), 0);
  }

  function openFind() {
    v.els.sidebar.classList.remove("is-collapsed");
    v.els.tabs.value = "search";
    switchPanel("search");
  }

  function showLoading(on) {
    if (!v.els) return;
    v.els.loading.hidden = !on;
    if (on) v.els.empty.hidden = true;
  }

  function showEmpty(on) {
    if (v.els) v.els.empty.hidden = !on;
  }

  function showError(msg) {
    if (!v.els) return;
    v.els.emptyMsg.textContent = msg;
    showEmpty(true);
  }

  function setTitle(name) {
    v.title = name;
    const w = v.els?.win;
    if (!w) return;
    w.setTitle(name);
  }

  function onKey(e) {
    if (isTextInput(e)) return false;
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

  return { show, hide, isVisible, openFile, onQuit };
}
