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
//
// Phase 2 of the pc-ui refactor: zero `className:` props. Declarative
// chrome carries its rules inline via `style: {…}` (emotion handles
// nested selectors and `:host` is replaced by inline style on the
// outer widget). The imperative DOM created in renderPage / buildThumbs
// / renderResults gets its rules from per-window emotion classes
// captured at component render via activeCss.current.

import { createMutable, onCleanup } from "solid-js";
import {
  defineApp,
  VStack,
  HStack,
  Box,
  Icon,
  Label,
  TextField,
  Tabs,
  Button,
  Toolbar,
  Statusbar,
  Select,
  Tree,
  Empty,
  styled,
  useKeyHandler,
} from "pc-ui";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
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

const THUMB_WIDTH = 116; // px; thumbnails render at this CSS width
const SIDEBAR_WIDTH = 224; // px; matches former --viewer-sidebar-w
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

// ── Repeating shapes (styled helpers) ───────────────────────────────────

// Toolbar vertical divider between button groups.
const Divider = styled(Box, {
  alignSelf: "stretch",
  width: "1px",
  margin: "4px 3px",
  background: "rgb(var(--c-fg) / 0.2)",
});

// Toolbar/statusbar flex spacer.
const Spacer = styled(Box, { flex: "1 1 auto" });

// Toolbar buttons all share a min-width so single-icon glyphs don't
// collapse under their content.
const ToolBtn = styled(Button, { minWidth: "28px" });

// Side-panel overlay (empty / loading) — absolutely fills the scroll
// area, centers its column of content above page renders. `display: flex`
// overrides the UA `[hidden] { display: none }` default, so the nested
// branch reinstates it for the `hidden` attribute path the callers use.
const Overlay = styled(Box, {
  position: "absolute",
  inset: 0,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: "12px",
  background: "var(--bg-window)",
  zIndex: 5,
  "&[hidden]": { display: "none" },
});

// Per-instance API surface filled in on Solid mount so the wrapped
// create() below can route show(path) / openFile(entry) through to the
// live closure (defineApp's create() doesn't natively accept args to
// show()). Mirrors flick's pattern.
/** @type {any} */
let _exposedApi = {};

function Viewer() {
  const win = activeWin.current;
  // Capture the per-window emotion css() at render time. Imperative DOM
  // created later (page slots, thumbs, search rows, pdf.js text-layer
  // marks) all need shadow-scoped class names; activeCss.current is only
  // live during the synchronous component pass.
  const css = activeCss.current;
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

  // ── Pre-generated emotion classes for the imperative DOM ──────────
  // These elements are appended directly into `pagesEl` / `thumbsEl` /
  // `resultsEl` via document.createElement — outside any Solid render
  // pass — so we can't use widget calls there. Pre-generate the hashed
  // class names once at render time and stamp them on as elements are
  // built.
  const noop = () => "";
  const make = css || noop;

  // Page slot — wraps the canvas + text layer for a single rendered page.
  const pageSlotClass = make({
    position: "relative",
    background: "#fff",
    boxShadow: "0 2px 8px rgb(0 0 0 / 0.35)",
    flex: "0 0 auto",
  });

  // Canvas — the pixel render that pdf.js paints into.
  const pageCanvasClass = make({ display: "block" });

  // pdf.js text-layer wrapper. Verbatim translation of the upstream
  // text-layer CSS (web/pdf_viewer.css) into emotion's nested-selector
  // shape — every selector that the pdf.js TextLayer renderer relies on
  // is preserved, including the calc(...) font-size + transform recipe
  // that places glyphs on top of the canvas at the right scale.
  const textLayerClass = make({
    position: "absolute",
    inset: 0,
    overflow: "clip",
    opacity: 1,
    lineHeight: 1,
    textSizeAdjust: "none",
    forcedColorAdjust: "none",
    transformOrigin: "0 0",
    zIndex: 2,
    "--total-scale-factor": 1,
    "--min-font-size": 1,
    "--text-scale-factor":
      "calc(var(--total-scale-factor) * var(--min-font-size))",
    "--min-font-size-inv": "calc(1 / var(--min-font-size))",
    "& :is(span, br)": {
      color: "transparent",
      position: "absolute",
      whiteSpace: "pre",
      cursor: "var(--cursor-text)",
      transformOrigin: "0 0",
    },
    "& > :not(.markedContent), & .markedContent span:not(.markedContent)": {
      zIndex: 1,
      "--font-height": 0,
      fontSize: "calc(var(--text-scale-factor) * var(--font-height))",
      "--scale-x": 1,
      "--rotate": "0deg",
      transform:
        "rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv))",
    },
    "& .markedContent": { display: "contents" },
    "& ::selection": { background: "rgb(var(--c-accent) / 0.3)" },
    // Search-hit marks live inside the text layer wrapped around the
    // matched glyphs; the wrapping code stamps the `hit` class on each.
    "& mark.viewer-hit": {
      backgroundColor: "rgb(var(--c-accent) / 0.35)",
      color: "transparent",
      borderRadius: "2px",
    },
    "& mark.viewer-hit.is-current": {
      backgroundColor: "rgb(var(--c-accent) / 0.65)",
    },
  });

  // Thumbnail tile in the side rail.
  const thumbClass = make({
    appearance: "none",
    background: "none",
    border: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "3px",
    cursor: "var(--cursor-pointer)",
    color: "inherit",
    "& .viewer-thumb-canvas": {
      width: "116px",
      height: "var(--thumb-h, 150px)",
      background: "#fff",
      border: "1px solid rgb(var(--c-fg) / 0.3)",
      boxShadow: "0 1px 3px rgb(0 0 0 / 0.25)",
      display: "block",
      overflow: "hidden",
    },
    "& .viewer-thumb-canvas canvas": {
      display: "block",
      width: "100%",
      height: "auto",
    },
    "& .viewer-thumb-num": { fontSize: "0.85em", opacity: 0.7 },
    "&.is-selected .viewer-thumb-canvas": {
      borderColor: "rgb(var(--c-accent))",
      outline: "2px solid rgb(var(--c-accent) / 0.7)",
    },
    "&.is-selected .viewer-thumb-num": {
      opacity: 1,
      color: "rgb(var(--c-accent))",
    },
  });

  // Search-result row.
  const resultClass = make({
    appearance: "none",
    textAlign: "left",
    background: "none",
    border: 0,
    borderBottom: "1px solid rgb(var(--c-fg) / 0.12)",
    padding: "6px 10px",
    cursor: "var(--cursor-pointer)",
    color: "inherit",
    display: "flex",
    gap: "8px",
    alignItems: "baseline",
    font: "inherit",
    "&:hover": { background: "rgb(var(--c-fg) / 0.06)" },
    "&.is-current": { background: "rgb(var(--c-accent) / 0.18)" },
    "& .viewer-result-page": {
      flex: "0 0 auto",
      opacity: 0.6,
      fontSize: "0.85em",
    },
    "& .viewer-result-text": {
      flex: "1 1 auto",
      display: "-webkit-box",
      WebkitLineClamp: 2,
      lineClamp: 2,
      WebkitBoxOrient: "vertical",
      overflow: "hidden",
    },
    "& mark": {
      background: "rgb(var(--c-accent) / 0.35)",
      color: "inherit",
      borderRadius: "2px",
    },
  });

  // "+ N more" footer at the bottom of the result list when matches
  // exceed RESULT_CAP.
  const resultMoreClass = make({
    padding: "8px 10px",
    opacity: 0.6,
    fontSize: "0.9em",
  });

  // Toolbar's page-number input — TextField doesn't accept `style:` (only
  // `class: className`), so the chrome rules live in an emotion class
  // generated here and applied via the ref callback below.
  const pageInputClass = make({
    width: "3.2em",
    textAlign: "center",
    background: "var(--bg-input)",
    color: "rgb(var(--c-fg))",
    border: "1px solid rgb(var(--c-fg) / 0.3)",
    borderRadius: "3px",
    padding: "2px 4px",
    font: "inherit",
  });

  // Search panel's find input — same TextField-doesn't-take-style story.
  const searchInputClass = make({
    width: "100%",
    boxSizing: "border-box",
    background: "var(--bg-input)",
    color: "rgb(var(--c-fg))",
    border: "1px solid rgb(var(--c-fg) / 0.3)",
    borderRadius: "3px",
    padding: "4px 6px",
    font: "inherit",
  });

  // Toolbar zoom Select — Select doesn't accept `style:` either, so we
  // stamp the min-width via the ref like the inputs above.
  const zoomSelectClass = make({ minWidth: "104px" });

  // Closure-local DOM refs captured via ref callbacks. Imperative
  // rendering paths read these (page slots column, thumbs, outline,
  // results list, text-layer search highlights).
  /** @type {HTMLElement | null} */ let scrollEl = null;
  /** @type {HTMLElement | null} */ let pagesEl = null;
  /** @type {HTMLElement | null} */ let thumbsEl = null;
  /** @type {any} */ let outlineEl = null; // Tree widget host
  /** @type {any} */ let zoomSelectEl = null; // Select widget host
  /** @type {HTMLInputElement | null} */ let pageInputEl = null;
  /** @type {HTMLInputElement | null} */ let searchInputEl = null;
  /** @type {HTMLElement | null} */ let resultsEl = null;
  /** @type {any} */ let tabsEl = null; // Tabs widget host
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
      slot.className = pageSlotClass;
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
    canvas.className = pageCanvasClass;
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
    textDiv.className = textLayerClass;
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
      t.className = thumbClass;
      t.dataset.index = String(i);
      t.dataset.state = "";
      t.style.setProperty("--thumb-h", `${Math.round(THUMB_WIDTH * (d.h / d.w))}px`);
      const holder = document.createElement("span");
      // Stays a stable class name so the &.is-selected .viewer-thumb-canvas
      // and &.is-selected .viewer-thumb-num descendant selectors inside
      // thumbClass match — those rules live on the parent's emotion class.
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
        outlineEl.setNodes([]);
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
      outlineEl.setNodes(nodes);
      outlineEl.setExpanded(new Set(nodes.map((n) => n.id)));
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
      b.className = resultClass;
      b.dataset.k = String(k);
      const pageTag = document.createElement("span");
      // Plain class so the parent's emotion `& .viewer-result-page`
      // descendant rule matches.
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
      more.className = resultMoreClass;
      more.textContent = `+ ${matches.length - RESULT_CAP} more`;
      resultsEl.appendChild(more);
    }
  }

  function markCurrentResult() {
    if (!resultsEl) return;
    // resultClass is an emotion-hashed name, so query by data-k to find
    // the rendered rows and toggle `is-current` (matched by the parent's
    // `&.is-current` rule inside resultClass).
    for (const b of resultsEl.querySelectorAll("[data-k]")) {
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
    const cur = slots[m.page]?.querySelector("mark.viewer-hit.is-current");
    if (cur) /** @type {HTMLElement} */ (cur).scrollIntoView({ block: "center" });
    resultsEl
      ?.querySelector(`[data-k="${k}"]`)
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

  function textLayerOf(slot) {
    // textLayerClass is an emotion hash; the textLayer is the only <div>
    // child of the rendered slot (sibling to the canvas). Reach it
    // positionally so we don't have to look up the generated class name.
    return slot.querySelector("div");
  }

  function clearAllHighlights() {
    for (const slot of slots) {
      if (slot.dataset.state === "rendered") {
        const l = textLayerOf(slot);
        if (l) clearMarks(l);
      }
    }
  }

  function applyHighlights(pageIdx) {
    const slot = slots[pageIdx];
    if (!slot || slot.dataset.state !== "rendered") return;
    const layer = textLayerOf(slot);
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
        // `viewer-hit` is a plain class; the parent textLayer's emotion
        // rules include `& mark.viewer-hit` / `& mark.viewer-hit.is-current`.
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

  // ── View tree ───────────────────────────────────────────────────

  return VStack(
    {
      style: {
        height: "100%",
        minHeight: 0,
        background: "var(--bg-window)",
      },
    },
    // Root capture — used by setCurrentPage for activeElement check
    // (root.activeElement, not document.activeElement, since we're in
    // a shadow root).
    Box(
      {
        style: { display: "contents" },
        ref: (el) => {
          appRoot = /** @type {any} */ (el).getRootNode?.() || el;
        },
      },
      // ── Toolbar ──────────────────────────────────────────
      // Toolbar widget writes its `class: "pcui-toolbar"` via setAttribute
      // and the renderer's writeStyleProp would overwrite that if we
      // passed style: directly. The former 2px gap (vs the widget's
      // default 4px) is a tiny visual nicety; we leave it at the widget
      // default rather than fight the cascade.
      Toolbar(
        {},
        ToolBtn({
          onClick: toggleSidebar,
          ref: (el) => tooltip(el, "Show / hide panel"),
          label: Icon({ name: "list-box" }),
        }),
        Divider(),
        ToolBtn({
          onClick: () => goToPage(currentPage - 1),
          ref: (el) => tooltip(el, "Previous page (↑)"),
          label: Icon({ name: "chevron-up" }),
        }),
        TextField({
          autocomplete: "off",
          spellcheck: false,
          ariaLabel: "Page number",
          ref: (el) => {
            pageInputEl = el;
            el.classList.add(pageInputClass);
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
        Box(
          { style: { opacity: 0.7, marginRight: "2px", whiteSpace: "nowrap" } },
          Label({ text: () => ui.pageTotalText }),
        ),
        ToolBtn({
          onClick: () => goToPage(currentPage + 1),
          ref: (el) => tooltip(el, "Next page (↓)"),
          label: Icon({ name: "chevron-down" }),
        }),
        Divider(),
        ToolBtn({
          onClick: zoomOut,
          ref: (el) => tooltip(el, "Zoom out (−)"),
          label: Icon({ name: "minus" }),
        }),
        Select({
          onChange: (val) => {
            if (val === "fit-width") setFit("width");
            else if (val === "fit-page") setFit("page");
            else setScalePreset(parseFloat(val));
          },
          ref: (el) => {
            zoomSelectEl = el;
            el.classList.add(zoomSelectClass);
            tooltip(el, "Zoom");
            syncZoomSelect();
          },
        }),
        ToolBtn({
          onClick: zoomIn,
          ref: (el) => tooltip(el, "Zoom in (+)"),
          label: Icon({ name: "plus" }),
        }),
        Spacer(),
        ToolBtn({
          onClick: openFind,
          ref: (el) => tooltip(el, "Find (Ctrl/⌘+F)"),
          label: Icon({ name: "search" }),
        }),
      ),
      // ── Main split: sidebar + scroll area ────────────────
      HStack(
        { style: { flex: "1 1 auto", minHeight: 0 } },
        Box(
          {
            // Reactive width: when collapsed, the sidebar collapses to
            // zero width with a quick easing — same behavior the former
            // `.viewer-sidebar.is-collapsed` rule produced. The function-
            // valued style re-evaluates on every ui.sidebarCollapsed flip.
            style: () => ({
              flex: ui.sidebarCollapsed ? "0 0 0" : `0 0 ${SIDEBAR_WIDTH}px`,
              width: ui.sidebarCollapsed ? 0 : `${SIDEBAR_WIDTH}px`,
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              borderRight: ui.sidebarCollapsed
                ? "0"
                : "1px solid rgb(var(--c-fg) / 0.18)",
              overflow: "hidden",
              transition: "flex-basis 0.12s ease, width 0.12s ease",
            }),
          },
          Tabs({
            style: { flex: "0 0 auto" },
            variant: "subtle",
            value: () => ui.activePanel,
            onChange: switchPanel,
            ref: (el) => {
              tabsEl = el;
            },
            items: [
              { value: "thumbs", label: "Pages" },
              { value: "outline", label: "Contents" },
              { value: "search", label: "Find" },
            ],
          }),
          Box(
            { style: { flex: "1 1 auto", position: "relative", minHeight: 0 } },
            // Pages panel — wraps the thumbnail column.
            Box(
              {
                style: {
                  position: "absolute",
                  inset: 0,
                  overflow: "auto",
                  display: "flex",
                  flexDirection: "column",
                  // [hidden] zeroes display — emotion's nested branch
                  // mirrors the former `.viewer-panel[hidden]` rule.
                  "&[hidden]": { display: "none" },
                },
                "data-panel": "thumbs",
                hidden: () => ui.activePanel !== "thumbs",
              },
              Box({
                style: {
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: "10px",
                  padding: "12px 8px",
                },
                ref: (el) => {
                  thumbsEl = el;
                },
              }),
            ),
            // Outline panel.
            Box(
              {
                style: {
                  position: "absolute",
                  inset: 0,
                  overflow: "auto",
                  display: "flex",
                  flexDirection: "column",
                  "&[hidden]": { display: "none" },
                },
                "data-panel": "outline",
                hidden: () => ui.activePanel !== "outline",
              },
              Box(
                {
                  // Outline pane occupies the panel's flex space and pads
                  // its content; the Tree fills the wrapper. Visible only
                  // when buildOutline found a document outline.
                  style: { flex: "1 1 auto", padding: "4px", overflow: "auto" },
                  hidden: () => ui.outlineHidden,
                },
                Tree({
                  onSelect: onOutlineSelect,
                  ref: (el) => {
                    outlineEl = el;
                  },
                }),
              ),
              Box(
                {
                  style: { margin: "16px 12px" },
                  hidden: () => ui.outlineEmptyHidden,
                },
                Empty({ text: "No contents in this document" }),
              ),
            ),
            // Search panel.
            Box(
              {
                style: {
                  position: "absolute",
                  inset: 0,
                  overflow: "auto",
                  display: "flex",
                  flexDirection: "column",
                  "&[hidden]": { display: "none" },
                },
                "data-panel": "search",
                hidden: () => ui.activePanel !== "search",
              },
              Box(
                { style: { flex: "0 0 auto", padding: "8px" } },
                TextField({
                  placeholder: "Find in document…",
                  autocomplete: "off",
                  spellcheck: false,
                  ariaLabel: "Find in document",
                  onInput: onSearchInput,
                  ref: (el) => {
                    searchInputEl = el;
                    el.classList.add(searchInputClass);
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
              Box(
                {
                  style: {
                    flex: "0 0 auto",
                    padding: "2px 10px 6px",
                    opacity: 0.7,
                    fontSize: "0.9em",
                  },
                  hidden: () => !ui.searchSummaryVisible,
                },
                Label({ text: () => ui.searchSummaryText }),
              ),
              Box({
                style: {
                  flex: "1 1 auto",
                  display: "flex",
                  flexDirection: "column",
                },
                ref: (el) => {
                  resultsEl = el;
                },
              }),
              Empty({
                hidden: () => !ui.searchEmptyVisible,
                text: "No matches",
              }),
            ),
          ),
        ),
        // Right pane — scrollable page column with empty / loading overlays.
        Box(
          {
            style: {
              flex: "1 1 auto",
              position: "relative",
              overflow: "auto",
              background: "rgb(var(--c-fg) / 0.1)",
            },
            ref: (el) => {
              scrollEl = el;
              el.addEventListener("scroll", onScroll, { passive: true });
              resizeObserver = new ResizeObserver(() => scheduleFit());
              resizeObserver.observe(el);
            },
          },
          Box({
            style: {
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: "14px",
              padding: "16px",
              minHeight: "100%",
              boxSizing: "border-box",
            },
            ref: (el) => {
              pagesEl = el;
            },
          }),
          Overlay(
            { hidden: () => !ui.emptyVisible },
            Box(
              { style: { opacity: 0.7, margin: 0 } },
              Label({ text: () => ui.emptyMsg }),
            ),
            Button({
              style: {
                padding: "6px 16px",
                background: "var(--bg-button)",
                color: "rgb(var(--c-fg))",
                border: "1px solid rgb(var(--c-fg) / 0.35)",
                borderRadius: "4px",
                cursor: "var(--cursor-pointer)",
                font: "inherit",
                "&:hover": { background: "rgb(var(--c-accent) / 0.15)" },
              },
              onClick: openViaPicker,
              label: "Open PDF…",
            }),
          ),
          Overlay(
            { hidden: () => !ui.loading },
            // The original used native <progress class="viewer-progress">
            // (no determinate value, so the browser drew the indeterminate
            // animation). A plain Box at 180px wide here keeps the layout
            // identical without re-introducing a progress element — apps
            // shouldn't add new <progress> bars under the pc-ui refactor
            // unless they're actually progressing toward a known total.
            Box({ style: { width: "180px" } }),
            Box({ style: { opacity: 0.7, margin: 0 } }, "Opening…"),
          ),
        ),
      ),
      // ── Status bar ───────────────────────────────────────
      // Statusbar children inherit user-select:text from the parent
      // cb-statusbar block in css/base.css, so the page/zoom labels are
      // copy-and-pasteable without needing the .cb-selectable utility.
      Statusbar(
        {},
        Label({ text: () => ui.statusPageText }),
        Spacer(),
        Box(
          { style: { fontVariantNumeric: "tabular-nums" } },
          Label({ text: () => ui.statusZoomText }),
        ),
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
