// Viewer side panel — the collapsible tabbed sidebar (Pages / Contents / Find),
// a faithful port of v1 legacy/apps/viewer (template.html aside + style.css:41-158).
// It consumes the PdfView controller's inert seams — renderThumbnail (Pages),
// outline (Contents), pageText + highlight (Find) — and holds all panel state in
// signals so switching tabs preserves it. The aside width animates via an
// imperative BoxHandle.setStyle (a reactive style prop isn't a thing), so the
// collapse transition runs without rebuilding the panel contents.
import { Box, Text, Input, Image, Tabs, Tab, Tree, Empty } from "pc-ui";
import type { StyleObject, BoxHandle, ElementSpec, PdfViewController, PdfOutlineNode, TreeNode, WidgetTree } from "pc-ui";
import { createSignal, createEffect } from "solid";
import { timeout } from "pc-os/time";
import { findMatches, snippet } from "./search-util.ts";

export type ViewerTab = "thumbs" | "outline" | "search";

export interface ViewerSidebarProps {
  open: () => boolean;
  activeTab: () => ViewerTab;
  onTab: (t: ViewerTab) => void;
  pageCount: () => number;
  currentPage: () => number;
  goToPage: (page: number) => void;
  controller: () => PdfViewController | null;
  /** The parent calls the registered fn (Find button / Ctrl+F) to focus search. */
  registerSearchFocus: (focus: () => void) => void;
}

interface FindHit { page: number; before: string; match: string; after: string; }

const RESULT_CAP = 300;

const ASIDE: StyleObject = { flex: "0 0 224px", width: "224px", display: "flex", flexDirection: "column", minHeight: "0", borderRight: "1px solid rgb(var(--c-fg) / 0.18)", overflow: "hidden", transition: "flex-basis 0.12s ease, width 0.12s ease" };
const PANELS: StyleObject = { flex: "1 1 auto", position: "relative", minHeight: "0" };
const PANEL: StyleObject = { position: "absolute", inset: "0", overflow: "auto", display: "flex", flexDirection: "column" };
const THUMBS: StyleObject = { display: "flex", flexDirection: "column", alignItems: "center", gap: "10px", padding: "12px 8px" };
const THUMB: StyleObject = { display: "flex", flexDirection: "column", alignItems: "center", gap: "3px", cursor: "var(--cursor-pointer)" };
const THUMB_IMG: StyleObject = { width: "116px", height: "auto", background: "#fff", border: "1px solid rgb(var(--c-fg) / 0.3)", boxShadow: "0 1px 3px rgb(0 0 0 / 0.25)", display: "block" };
const THUMB_IMG_SEL: StyleObject = { ...THUMB_IMG, borderColor: "rgb(var(--c-accent))", outline: "2px solid rgb(var(--c-accent) / 0.7)" };
const THUMB_NUM: StyleObject = { fontSize: "0.85em", opacity: 0.7 };
const THUMB_NUM_SEL: StyleObject = { fontSize: "0.85em", opacity: 1, color: "rgb(var(--c-accent))" };
const SEARCH_BAR: StyleObject = { flex: "0 0 auto", padding: "8px" };
const SEARCH_INPUT: StyleObject = { width: "100%", boxSizing: "border-box" };
const SUMMARY: StyleObject = { flex: "0 0 auto", padding: "2px 10px 6px", opacity: 0.7, fontSize: "0.9em" };
const RESULTS: StyleObject = { flex: "1 1 auto", display: "flex", flexDirection: "column" };
const RESULT: StyleObject = { textAlign: "left", borderBottom: "1px solid rgb(var(--c-fg) / 0.12)", padding: "6px 10px", cursor: "var(--cursor-pointer)", display: "flex", gap: "8px", alignItems: "baseline", "&:hover": { background: "rgb(var(--c-fg) / 0.06)" } };
const RESULT_PAGE: StyleObject = { flex: "0 0 auto", opacity: 0.6, fontSize: "0.85em" };
const RESULT_TEXT: StyleObject = { flex: "1 1 auto", overflow: "hidden" };
const HIT_MARK: StyleObject = { background: "rgb(var(--c-accent) / 0.35)", borderRadius: "2px" };
const OUTLINE_WRAP: StyleObject = { flex: "1 1 auto", padding: "4px" };
const EMPTY_WRAP: StyleObject = { margin: "16px 12px" };

// PdfOutlineNode → TreeNode (drop the page; the id→page lookup drives nav).
function toTreeNodes(nodes: PdfOutlineNode[]): TreeNode[] {
  return nodes.map((n) => {
    const t: TreeNode = { id: n.id, label: n.label };
    if (n.children && n.children.length) t.children = toTreeNodes(n.children);
    return t;
  });
}
function indexPages(nodes: PdfOutlineNode[], into: Map<string, number>): void {
  for (const n of nodes) {
    if (n.page !== null) into.set(n.id, n.page);
    if (n.children) indexPages(n.children, into);
  }
}

export function ViewerSidebar(props: ViewerSidebarProps): ElementSpec {
  const [thumbs, setThumbs] = createSignal<string[]>([]);
  const [nodes, setNodes] = createSignal<PdfOutlineNode[]>([]);
  const [query, setQuery] = createSignal("");
  const [hits, setHits] = createSignal<FindHit[]>([]);
  const [searched, setSearched] = createSignal(false);
  let pagesById = new Map<string, number>();
  let searchHandle: BoxHandle | null = null;
  let asideHandle: BoxHandle | null = null;
  props.registerSearchFocus(() => searchHandle?.focus());

  // Animate the aside open/collapse without rebuilding its contents.
  createEffect(() => {
    const open = props.open();
    asideHandle?.setStyle("flexBasis", open ? "224px" : "0");
    asideHandle?.setStyle("width", open ? "224px" : "0");
    asideHandle?.setStyle("borderRightWidth", open ? "1px" : "0");
  });

  // Render thumbnails + fetch the outline when a new document loads.
  createEffect(() => {
    const n = props.pageCount();
    const c = props.controller();
    if (n <= 0 || !c) { setThumbs([]); setNodes([]); pagesById = new Map(); return; }
    void (async () => {
      const urls: string[] = [];
      for (let i = 1; i <= n; i++) urls.push(await c.renderThumbnail(i));
      setThumbs(urls);
    })();
    void (async () => {
      const ol = await c.outline();
      const map = new Map<string, number>();
      indexPages(ol, map);
      pagesById = map;
      setNodes(ol);
    })();
  });

  // ── Find (debounced search across all pages, v1 runSearch) ──────────────────
  let searchCancel: (() => void) | null = null;
  function runSearch(raw: string): void {
    setQuery(raw);
    const q = raw.trim();
    searchCancel?.();
    const c = props.controller();
    if (!q || !c) { setHits([]); setSearched(false); c?.clearHighlight(); return; }
    searchCancel = timeout(200, () => {
      void (async () => {
        const out: FindHit[] = [];
        for (let p = 1; p <= props.pageCount() && out.length < RESULT_CAP; p++) {
          const text = await c.pageText(p);
          for (const at of findMatches(text, q)) {
            const s = snippet(text, at, q.length);
            out.push({ page: p, before: s.before, match: s.match, after: s.after });
            if (out.length >= RESULT_CAP) break;
          }
        }
        setHits(out);
        setSearched(true);
        c.highlight(q);
      })();
    });
  }

  function switchTab(t: string): void {
    if (t === "thumbs" || t === "outline" || t === "search") {
      props.onTab(t);
      if (t === "search") timeout(0, () => searchHandle?.focus());
    }
  }

  // ── panels (mounted-by-tab; state lives in the signals above, so a tab switch
  //    re-reads it rather than losing it) ───────────────────────────────────────
  const pagesPanel = (): WidgetTree => (
    <Box data-viewer-panel="thumbs" style={PANEL}>
      <Box style={THUMBS}>
        {() => {
          const cur = props.currentPage(); // re-run the rail when the page changes → move the selection ring
          return thumbs().map((url, i) => {
            const page = i + 1;
            const sel = cur === page;
            return (
              <Box role="button" data-viewer-thumb={String(page)} style={THUMB} onClick={() => props.goToPage(page)}>
                <Image src={url} style={sel ? THUMB_IMG_SEL : THUMB_IMG} />
                <Text style={sel ? THUMB_NUM_SEL : THUMB_NUM}>{String(page)}</Text>
              </Box>
            );
          });
        }}
      </Box>
    </Box>
  );

  const contentsPanel = (): WidgetTree => (
    <Box data-viewer-panel="outline" style={PANEL}>
      {() => nodes().length
        ? <Tree style={OUTLINE_WRAP} nodes={toTreeNodes(nodes())} onSelect={(s: { id: string }) => { const p = pagesById.get(s.id); if (p != null) props.goToPage(p); }} />
        : <Box style={EMPTY_WRAP}><Empty>No contents in this document</Empty></Box>}
    </Box>
  );

  const findPanel = (): WidgetTree => (
    <Box data-viewer-panel="search" style={PANEL}>
      <Box style={SEARCH_BAR}>
        <Input
          value={query()}
          placeholder="Find in document…"
          style={SEARCH_INPUT}
          data-viewer-search
          controllerRef={(h: BoxHandle) => { searchHandle = h; }}
          onInput={(v: string) => runSearch(v)}
        />
      </Box>
      {() => searched() ? <Text style={SUMMARY} data-viewer-search-summary>{hits().length ? `${hits().length} match${hits().length === 1 ? "" : "es"}` : "No matches"}</Text> : null}
      <Box style={RESULTS}>
        {() => hits().slice(0, RESULT_CAP).map((h) => (
          <Box role="button" data-viewer-result={String(h.page)} style={RESULT} onClick={() => props.goToPage(h.page)}>
            <Text style={RESULT_PAGE}>{`p.${h.page}`}</Text>
            <Text style={RESULT_TEXT}>{h.before}<Text style={HIT_MARK}>{h.match}</Text>{h.after}</Text>
          </Box>
        ))}
      </Box>
    </Box>
  );

  return (
    <Box data-viewer-sidebar="" style={ASIDE} controllerRef={(h: BoxHandle) => { asideHandle = h; }}>
      {() => (
        <Tabs value={props.activeTab()} onChange={switchTab} variant="subtle">
          <Tab value="thumbs">Pages</Tab>
          <Tab value="outline">Contents</Tab>
          <Tab value="search">Find</Tab>
        </Tabs>
      )}
      <Box style={PANELS}>
        {() => {
          const t = props.activeTab();
          return t === "thumbs" ? pagesPanel() : t === "outline" ? contentsPanel() : findPanel();
        }}
      </Box>
    </Box>
  );
}
