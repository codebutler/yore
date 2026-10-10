// Viewer's controller: what the window does with a PDF. The PdfPages widget
// (sdk/gui) shows the document and reports it in values — its pages and
// table of contents, the page in view, the zoom, what Find found — and this
// file turns those into the view's signals and turns the toolbar, keys,
// outline and results list into PdfPages requests. Opening a file, the
// password prompt and the error and loading overlays are the app's.

import { readBlob, stat } from "../../sdk/system/files.ts";
import { alertDialog, promptDialog, openFileDialog } from "../../sdk/system/dialog.ts";
import type { PdfFindMatch, PdfFit, PdfOutlineEntry, Window } from "../../sdk/gui/toolkit.ts";
import type { TreeNode } from "../../sdk/gui/toolkit.ts";
import { clampScale, nextZoom, parsePageInput, formatZoom } from "./store.ts";
import type { ViewerViewHandle, SearchMatchItem } from "./view.ts";

const RESULT_CAP = 300; // most search results to list at once

const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 4];

function basename(path: string | undefined | null): string {
  if (!path) return "Viewer";
  const parts = String(path).split("/");
  return parts[parts.length - 1] || "Viewer";
}

function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let t = 0;
  return (...args: A) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms) as unknown as number;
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

export function mountViewerEngine(
  window: Window,
  view: ViewerViewHandle,
  openDocument: (path: string) => Promise<void>,
): ViewerEngine {
  const { pages } = view;
  let path: string | null = null;
  let numPages = 0;
  let currentPage = 0;
  let zoom = 1;
  let fit: PdfFit | null = "width";
  let loadSeq = 0;
  const outlinePages = new Map<string, number | null>();
  let search: { query: string; matches: readonly PdfFindMatch[]; current: number } = {
    query: "",
    matches: [],
    current: -1,
  };

  // ── Zoom select ─────────────────────────────────────────────────

  function syncZoom(): void {
    const opts: { value: string; label: string }[] = [
      { value: "fit-width", label: "Fit width" },
      { value: "fit-page", label: "Fit page" },
    ];
    let cur: string;
    if (fit) {
      cur = `fit-${fit}`;
    } else {
      const match = ZOOM_PRESETS.find((p) => Math.abs(p - zoom) < 1e-3);
      if (match != null) cur = String(match);
      else {
        opts.push({ value: String(zoom), label: formatZoom(zoom) });
        cur = String(zoom);
      }
    }
    for (const p of ZOOM_PRESETS) opts.push({ value: String(p), label: formatZoom(p) });
    view.zoomOptions.set(opts);
    view.zoomValue.set(cur);
    view.statusZoomText.set(formatZoom(zoom));
  }

  // ── Open ────────────────────────────────────────────────────────

  async function loadPath(next: string): Promise<void> {
    const seq = ++loadSeq;
    view.loadingVisible.set(true);
    view.emptyVisible.set(false);
    try {
      const bytes = new Uint8Array(await (await readBlob(next)).arrayBuffer());
      if (seq !== loadSeq) return;
      path = next;
      view.searchQuery.set("");
      pages.open(bytes);
    } catch (err) {
      if (seq !== loadSeq) return;
      console.warn("[viewer] open failed", err);
      const msg = (err as { message?: string } | null)?.message;
      showError(msg ? `Couldn't open this PDF — ${msg}` : "Couldn't open this PDF.");
      view.loadingVisible.set(false);
    }
  }

  async function openViaPicker(): Promise<void> {
    const picked = await openFileDialog({ title: "Open PDF", okLabel: "Open", folder: "/" });
    if (!picked) return;
    const st = await stat(picked).catch(() => null);
    const isPdf =
      st && (st.mime === "application/pdf" || /\.pdf$/i.test(st.origName || st.name || picked));
    if (!isPdf) {
      await alertDialog("That file isn't a PDF.", { parent: window, title: "Can't open" });
      return;
    }
    await openDocument(picked);
  }

  pages.onLoad((doc) => {
    numPages = doc.pages;
    currentPage = 0;
    window.title(basename(path));
    view.loadingVisible.set(false);
    view.emptyVisible.set(false);
    view.pageTotalText.set(`of ${numPages}`);
    setOutline(doc.outline);
  });

  pages.onLoadError((error) => {
    view.loadingVisible.set(false);
    if (error.reason === "password") showError("This document is password-protected.");
    else if (error.message) showError(`Couldn't open this PDF — ${error.message}`);
    else showError("Couldn't open this PDF.");
  });

  pages.onPasswordRequest((request) => {
    const msg = request.retry
      ? "Incorrect password — try again:"
      : "This document is password-protected. Enter its password:";
    void promptDialog(msg, { parent: window, title: "Password required" }).then((pw) => {
      if (pw == null) pages.cancelPassword();
      else pages.password(pw);
    });
  });

  pages.onPageChange((page) => {
    currentPage = page;
    if (!view.pageInputFocused.get()) view.pageInputValue.set(String(page + 1));
    view.statusPageText.set(`Page ${page + 1} of ${numPages}`);
  });

  pages.onZoomChange((next, nextFit) => {
    zoom = next;
    fit = nextFit;
    syncZoom();
  });

  function showError(msg: string): void {
    view.emptyMsg.set(msg);
    view.emptyVisible.set(true);
  }

  // ── Zoom ────────────────────────────────────────────────────────

  function zoomIn(): void {
    pages.zoom(clampScale(nextZoom(zoom, 1)));
  }
  function zoomOut(): void {
    pages.zoom(clampScale(nextZoom(zoom, -1)));
  }
  function onZoomChange(val: string): void {
    if (val === "fit-width") pages.fit("width");
    else if (val === "fit-page") pages.fit("page");
    else {
      const s = parseFloat(val);
      if (Number.isFinite(s)) pages.zoom(clampScale(s));
    }
  }

  // ── Navigation ──────────────────────────────────────────────────

  function goToPage(idx: number): void {
    if (!numPages) return;
    pages.page(Math.max(0, Math.min(numPages - 1, idx)));
  }

  function commitPageInput(raw: string): void {
    const n = parsePageInput(raw, numPages);
    if (n == null) {
      view.pageInputValue.set(String(currentPage + 1));
      return;
    }
    goToPage(n - 1);
  }

  // ── Outline ─────────────────────────────────────────────────────

  function setOutline(outline: readonly PdfOutlineEntry[]): void {
    outlinePages.clear();
    let id = 0;
    const toNodes = (entries: readonly PdfOutlineEntry[]): TreeNode[] =>
      entries.map((entry) => {
        const nid = `o${id++}`;
        outlinePages.set(nid, entry.page);
        return entry.children.length
          ? { id: nid, label: entry.title, children: toNodes(entry.children) }
          : { id: nid, label: entry.title };
      });
    const nodes = toNodes(outline);
    view.outlineExpanded.set(new Set(nodes.map((n) => n.id)));
    view.outlineNodes.set(nodes);
  }

  function onOutlineSelect(id: string): void {
    const page = outlinePages.get(id);
    if (page != null) pages.jumpToPage(page);
  }

  // ── Find ────────────────────────────────────────────────────────

  pages.onFindResults((results) => {
    search = { query: results.query, matches: results.matches, current: results.current };
    renderResults();
  });

  const scheduleFind = debounce((raw: string) => pages.find(raw), 200);

  function onSearchInput(raw: string): void {
    view.searchQuery.set(raw);
    scheduleFind(raw);
  }
  function onSearchEnter(shift: boolean): void {
    if (search.matches.length) showMatch(search.current + (shift ? -1 : 1));
  }

  function renderResults(): void {
    const { matches, query } = search;
    view.searchSummaryVisible.set(!!query);
    if (query)
      view.searchSummary.set(
        matches.length
          ? `${matches.length} match${matches.length === 1 ? "" : "es"}`
          : "No matches",
      );
    view.searchEmptyVisible.set(!!query && matches.length === 0);
    const shown: SearchMatchItem[] = matches.slice(0, RESULT_CAP).map((m, k) => ({
      k,
      page: m.page,
      before: m.before,
      match: m.match,
      after: m.after,
    }));
    view.searchMatches.set(shown);
    view.searchCurrent.set(search.current);
  }

  function showMatch(k: number): void {
    const count = search.matches.length;
    if (!count) return;
    k = ((k % count) + count) % count;
    search.current = k;
    view.searchCurrent.set(k);
    pages.showMatch(k);
  }

  // ── Panels / window ─────────────────────────────────────────────

  function toggleSidebar(): void {
    view.sidebarShown.set(!view.sidebarShown.get());
  }
  function onTabChange(val: string): void {
    // Deferred a tick so the pane is visible (unhidden) before focus lands.
    if (val === "search") setTimeout(() => view.focusSearch(), 0);
  }
  function openFind(): void {
    view.sidebarShown.set(true);
    view.activeTab.set("search");
  }

  window.onKey((e) => {
    if (e.inText) return;
    if ((e.meta || e.ctrl) && (e.key === "f" || e.key === "F")) {
      openFind();
      e.consume();
      return;
    }
    if (e.alt) return;
    if (e.meta || e.ctrl) {
      if (e.key === "+" || e.key === "=") {
        zoomIn();
        e.consume();
        return;
      }
      if (e.key === "-") {
        zoomOut();
        e.consume();
        return;
      }
      return;
    }
    switch (e.key) {
      case "+":
      case "=":
        zoomIn();
        e.consume();
        return;
      case "-":
        zoomOut();
        e.consume();
        return;
      case "ArrowRight":
      case "PageDown":
        goToPage(currentPage + 1);
        e.consume();
        return;
      case "ArrowLeft":
      case "PageUp":
        goToPage(currentPage - 1);
        e.consume();
        return;
      case "Home":
        goToPage(0);
        e.consume();
        return;
      case "End":
        goToPage(numPages - 1);
        e.consume();
        return;
    }
  });
  syncZoom();

  return {
    loadPath,
    openViaPicker,
    toggleSidebar,
    onTabChange,
    openFind,
    zoomIn,
    zoomOut,
    goToPage,
    goPrev: () => goToPage(currentPage - 1),
    goNext: () => goToPage(currentPage + 1),
    commitPageInput,
    onZoomChange,
    onOutlineSelect,
    onSearchInput,
    onSearchEnter,
    onMatchClick: showMatch,
    dispose() {
      loadSeq++;
    },
  };
}
