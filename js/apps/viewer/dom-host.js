// Viewer's DOM-side rendering engine — the toolkit port's counterpart to the
// classic index.js's page-rendering machinery. Continuous vertical scroll of
// lazily rendered pages (IntersectionObserver-driven), thumbnails, and the
// DOM text-layer search-highlight walk are genuinely DOM/pdf.js-bound (per
// .claude/rules/gui-apps.md's porting playbook: "pdfjs machinery stays in
// dom-host") — this file owns all of it, adopting the `scrollHost`/
// `thumbsHost` opaque elements view.ts exposes via `hostEl`. Everything
// else (toolbar state, outline tree, search results, empty/loading
// overlays) is toolkit-native and driven by writing the view's signals —
// this file never builds or styles a widget itself.

import { readBlob, stat } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { alertDialog, promptDialog } from "../../dialog.js";
import { loadDocument, TextLayer } from "./pdf-engine.js";
import { clampScale, nextZoom, parsePageInput, findMatches, snippet, formatZoom } from "./store.ts";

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

// Build the rendering engine for one Viewer window. `chrome` is the
// toolkit's WindowChrome (title/key handler); `view` is the handle
// `buildViewerView` returned (signals + the scrollHost/thumbsHost opaque
// elements). Returns `{ loadPath, openViaPicker, ...every handler
// view.ts's ViewerViewHandlers calls, dispose }`.
// pdf.js's TextLayer.render() positions each span with INLINE styles that
// only make sense combined with pdf.js's own base rules (per-span
// `--font-height`/`--scale-x`/`--rotate` custom props, consumed by a
// `calc()`/`transform` rule on the PARENT selector) — this is the toolkit's
// one sanctioned "third party's own injected DOM the toolkit doesn't own"
// case (.claude/rules/gui-apps.md's `rootCss` note, CodeMirror's `.cm-editor`
// is the other). Adapted verbatim from pdf.js's web/pdf_viewer.css (the
// classic app's style.css copied the same block). dom-host.js is the DOM
// boundary (plain .js, outside the no-DOM/toolkit-purity gates), so it's the
// legitimate place to inject a real `<style>` — scoped to this window's
// shadow root (appended once per window, alongside the pages it styles).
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

export function wireViewerEngine(chrome, view) {
  const scroll = /** @type {any} */ (view.scrollHost);
  const thumbsWrap = /** @type {any} */ (view.thumbsHost);

  const styleEl = document.createElement("style");
  styleEl.textContent = TEXT_LAYER_CSS;
  scroll.getRootNode().appendChild(styleEl);

  const pages = document.createElement("div");
  pages.style.cssText =
    "display:flex;flex-direction:column;align-items:center;gap:14px;padding:16px;min-height:100%;box-sizing:border-box;";
  scroll.appendChild(pages);

  const v = {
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
    loadSeq: 0,
    searchSeq: 0,
    scrollRaf: 0,
    search: { query: "", matches: [], current: -1 },
  };

  const dpr = () => Math.min(MAX_DPR, window.devicePixelRatio || 1);

  // ── Zoom select sync ─────────────────────────────────────────────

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
    view.zoomOptions.set(opts);
    view.zoomValue.set(cur);
  }
  function updateZoomStatus() {
    view.statusZoomText.set(formatZoom(v.scale));
  }

  // ── Open / load ─────────────────────────────────────────────────

  async function loadPath(path) {
    const seq = ++v.loadSeq;
    view.loadingVisible.set(true);
    view.emptyVisible.set(false);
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
        err?.message ? `Couldn't open this PDF — ${err.message}` : "Couldn't open this PDF.",
      );
    } finally {
      if (seq === v.loadSeq) view.loadingVisible.set(false);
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
        view.loadingVisible.set(false);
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

  async function buildDocUI(pdf, path) {
    teardownDoc();
    v.pdf = pdf;
    v.numPages = pdf.numPages;
    v.baseDims = await computeBaseDims(pdf);
    v.currentPage = 0;
    v.search = { query: "", matches: [], current: -1 };
    view.searchQuery.set("");
    renderResults();

    chrome.setTitle(basename(path));

    pages.replaceChildren();
    v.slots = [];
    v.pageObserver?.disconnect();
    v.pageObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) ensureRendered(Number(/** @type {any} */ (e.target).dataset.index));
        }
      },
      { root: scroll, rootMargin: RENDER_MARGIN },
    );

    for (let i = 0; i < v.numPages; i++) {
      const slot = document.createElement("div");
      slot.style.cssText =
        "position:relative;background:#fff;box-shadow:0 2px 8px rgb(0 0 0 / 0.35);flex:0 0 auto;";
      slot.dataset.index = String(i);
      slot.dataset.state = "";
      pages.appendChild(slot);
      v.slots.push(slot);
    }

    buildThumbs();
    await buildOutline();

    v.ready = true;
    applyScale(); // sizes slots, renders the visible range
    scroll.scrollTop = 0;
    view.emptyVisible.set(false);
    setCurrentPage(0);
    view.pageTotalText.set(`of ${v.numPages}`);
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
    canvas.style.display = "block";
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
    textDiv.style.cssText =
      "position:absolute;inset:0;overflow:clip;line-height:1;transform-origin:0 0;z-index:2;";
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
      const tl = new TextLayer({ textContentSource: tc, container: textDiv, viewport: vp });
      await tl.render();
    } catch (e) {
      console.warn("[viewer] textlayer", idx, e);
    }

    slot.replaceChildren(canvas, textDiv);
    slot.dataset.state = "rendered";
    if (v.search.query) applyHighlights(idx);
  }

  function renderVisible() {
    const root = scroll.getBoundingClientRect();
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
    const availW = scroll.clientWidth - pad;
    let s = availW / base.w;
    if (mode === "page") {
      const availH = scroll.clientHeight - pad;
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
    if (!view.pageInputFocused.get()) view.pageInputValue.set(String(idx + 1));
    view.statusPageText.set(`Page ${idx + 1} of ${v.numPages}`);
    updateThumbActive();
  }

  function commitPageInput(raw) {
    const n = parsePageInput(raw, v.numPages);
    if (n == null) {
      view.pageInputValue.set(String(v.currentPage + 1));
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
    const root = scroll.getBoundingClientRect();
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
    thumbsWrap.replaceChildren();
    v.thumbSlots = [];
    v.thumbObserver?.disconnect();
    v.thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) renderThumb(Number(/** @type {any} */ (e.target).dataset.index));
        }
      },
      { root: thumbsWrap, rootMargin: "200% 0px" },
    );

    for (let i = 0; i < v.numPages; i++) {
      const d = v.baseDims[i];
      const t = document.createElement("button");
      t.style.cssText =
        "appearance:none;background:none;border:0;padding:0;display:flex;flex-direction:column;align-items:center;gap:3px;cursor:var(--cursor-pointer);color:inherit;";
      t.dataset.index = String(i);
      t.dataset.state = "";
      const holder = document.createElement("span");
      holder.style.cssText = `width:${THUMB_WIDTH}px;height:${Math.round(THUMB_WIDTH * (d.h / d.w))}px;background:#fff;border:1px solid rgb(var(--c-fg) / 0.3);box-shadow:0 1px 3px rgb(0 0 0 / 0.25);display:block;overflow:hidden;`;
      const num = document.createElement("span");
      num.style.cssText = "font-size:0.85em;opacity:0.7;";
      num.textContent = String(i + 1);
      t.append(holder, num);
      t.addEventListener("click", () => goToPage(i));
      thumbsWrap.appendChild(t);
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
    const scaleT = THUMB_WIDTH / d.w;
    const vp = page.getViewport({ scale: scaleT });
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
    t.firstElementChild.replaceChildren(c);
  }

  function updateThumbActive() {
    for (let i = 0; i < v.thumbSlots.length; i++) {
      const on = i === v.currentPage;
      v.thumbSlots[i].style.borderColor = "";
      const holder = v.thumbSlots[i].firstElementChild;
      holder.style.borderColor = on ? "rgb(var(--c-accent))" : "rgb(var(--c-fg) / 0.3)";
      holder.style.outline = on ? "2px solid rgb(var(--c-accent) / 0.7)" : "";
      const num = v.thumbSlots[i].lastElementChild;
      num.style.opacity = on ? "1" : "0.7";
      num.style.color = on ? "rgb(var(--c-accent))" : "";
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
      view.outlineNodes.set([]);
      return;
    }
    let id = 0;
    const toNodes = (items) =>
      items.map((it) => {
        const nid = `o${id++}`;
        v.outlineDest.set(nid, it.dest);
        /** @type {any} */
        const node = { id: nid, label: it.title || "Untitled" };
        if (it.items && it.items.length) node.children = toNodes(it.items);
        return node;
      });
    const nodes = toNodes(outline);
    view.outlineExpanded.set(new Set(nodes.map((n) => n.id)));
    view.outlineNodes.set(nodes);
  }

  async function onOutlineSelect(id) {
    const dest = v.outlineDest.get(id);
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

  function countLabel(matches) {
    return matches.length
      ? `${matches.length} match${matches.length === 1 ? "" : "es"}`
      : "No matches";
  }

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
  const scheduleSearch = debounce((raw) => runSearch(raw), 200);

  function onSearchInput(raw) {
    view.searchQuery.set(raw);
    scheduleSearch(raw);
  }
  function onSearchEnter(shift) {
    if (v.search.matches.length) gotoMatch(v.search.current + (shift ? -1 : 1));
  }

  function renderResults() {
    const { matches, query } = v.search;
    view.searchSummaryVisible.set(!!query);
    if (query) view.searchSummary.set(countLabel(matches));
    view.searchEmptyVisible.set(!!query && matches.length === 0);
    const shown = matches.slice(0, RESULT_CAP).map((m, k) => ({
      k,
      page: m.page,
      before: m.snip.before,
      match: m.snip.match,
      after: m.snip.after,
    }));
    view.searchMatches.set(shown);
    view.searchCurrent.set(v.search.current);
  }

  async function gotoMatch(k) {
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
    const cur = v.slots[m.page]?.querySelector(".viewer-hit.is-current");
    if (cur) cur.scrollIntoView({ block: "center" });
  }

  function onMatchClick(k) {
    gotoMatch(k);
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
    if (cm && cm.page === pageIdx && marks[cm.occ]) {
      marks[cm.occ].classList.add("is-current");
      marks[cm.occ].style.backgroundColor = "rgb(var(--c-accent) / 0.65)";
    }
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
        mark.style.cssText =
          "background-color:rgb(var(--c-accent) / 0.35);color:transparent;border-radius:2px;";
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
    view.sidebarCollapsed.set(!view.sidebarCollapsed.get());
  }
  function onTabChange(val) {
    // Deferred a tick so the pane is visible (unhidden) before focus lands
    // — matches the classic's setTimeout(…, 0) in switchPanel().
    if (val === "search") setTimeout(() => view.focusSearch(), 0);
  }
  function openFind() {
    view.sidebarCollapsed.set(false);
    view.activeTab.set("search");
  }

  function showError(msg) {
    view.emptyMsg.set(msg);
    view.emptyVisible.set(true);
  }

  // ── Wiring ────────────────────────────────────────────────────────

  scroll.addEventListener("scroll", onScroll, { passive: true });
  const resizeObserver = new ResizeObserver(() => scheduleFit());
  resizeObserver.observe(scroll);
  v.resizeObserver = resizeObserver;

  chrome.onKey(onKey);
  syncZoomSelect();

  function onKey(e) {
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

  function onZoomChange(val) {
    if (val === "fit-width") setFit("width");
    else if (val === "fit-page") setFit("page");
    else setScalePreset(parseFloat(val));
  }

  function onOutlineSelectHandler(id) {
    void onOutlineSelect(id);
  }

  function dispose() {
    teardownDoc();
    v.resizeObserver?.disconnect();
    v.resizeObserver = null;
  }

  return {
    loadPath,
    openViaPicker,
    toggleSidebar,
    onTabChange,
    openFind,
    zoomIn,
    zoomOut,
    goToPage: (idx) => goToPage(idx),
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
