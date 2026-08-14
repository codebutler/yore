// Viewer's chrome — toolbar, collapsible sidebar (Pages/Contents/Find tabs),
// and the page scroll area — built on the sdk/gui toolkit. The actual pdf.js
// canvas rendering, IntersectionObserver-driven lazy paint, thumbnails, and
// DOM text-layer search highlighting are genuinely DOM-bound machinery (per
// .claude/rules/gui-apps.md's porting playbook: "pdfjs machinery stays in
// dom-host") — render-engine.ts owns all of it, adopting the
// `scrollHost`/`thumbsHost` opaque host elements this file exposes via the
// `hostEl` escape hatch. Everything else (toolbar state, outline tree,
// search results list, empty/loading overlays) is toolkit-native and
// reactive off the signals this file returns; render-engine.ts writes them,
// never touches their DOM.

import {
  Window,
  Box,
  Label,
  Span,
  Button,
  IconButton,
  Toolbar,
  ToolbarSeparator,
  Input,
  SearchField,
  Select,
  TabbedPane,
  Tree,
  StatusBar,
  EmptyState,
  Progress,
  SplitView,
  each,
  effect,
  computed,
  signal,
  accent,
  fg,
  type WindowChrome,
  type Signal,
  type TreeNode,
  type SelectOption,
} from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface SearchMatchItem {
  k: number;
  page: number;
  before: string;
  match: string;
  after: string;
}

export interface ViewerViewHandlers {
  onToggleSidebar: () => void;
  onPrev: () => void;
  onNext: () => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFind: () => void;
  onOpen: () => void;
  onPageCommit: (raw: string) => void;
  onZoomChange: (value: string) => void;
  onTabChange: (value: string) => void;
  onOutlineSelect: (id: string) => void;
  onSearchInput: (value: string) => void;
  onSearchEnter: (shift: boolean) => void;
  onMatchClick: (k: number) => void;
}

export interface ViewerViewHandle {
  root: Window;
  /** Opaque host elements — render-engine.ts appends the real pdf.js canvas/
   *  IntersectionObserver-driven DOM into these. Never read/cast in .ts app
   *  code — pass straight through to render-engine.ts (see `Widget.hostEl`). */
  scrollHost: Host;
  thumbsHost: Host;

  sidebarCollapsed: Signal<boolean>;
  activeTab: Signal<string>;
  outlineNodes: Signal<TreeNode[]>;
  outlineExpanded: Signal<Set<string>>;
  outlineValue: Signal<string | null>;
  searchQuery: Signal<string>;
  searchSummary: Signal<string>;
  searchSummaryVisible: Signal<boolean>;
  searchEmptyVisible: Signal<boolean>;
  searchMatches: Signal<SearchMatchItem[]>;
  searchCurrent: Signal<number>;
  pageInputValue: Signal<string>;
  pageTotalText: Signal<string>;
  zoomOptions: Signal<SelectOption[]>;
  zoomValue: Signal<string>;
  statusPageText: Signal<string>;
  statusZoomText: Signal<string>;
  emptyVisible: Signal<boolean>;
  emptyMsg: Signal<string>;
  loadingVisible: Signal<boolean>;

  /** True while the page-number field is being edited — render-engine.ts must not
   *  clobber it mid-type (mirrors the classic's `activeElement !== input`
   *  guard). */
  pageInputFocused: Signal<boolean>;

  /** Focus the Find field — render-engine.ts calls this when the "search" tab
   *  becomes active (classic's `switchPanel`'s `setTimeout(…focus…)`). */
  focusSearch(): void;
}

export function buildViewerView(chrome: WindowChrome, h: ViewerViewHandlers): ViewerViewHandle {
  const sidebarCollapsed = signal(false);
  const activeTab = signal("thumbs");
  const outlineNodes = signal<TreeNode[]>([]);
  const outlineExpanded = signal<Set<string>>(new Set());
  const outlineValue = signal<string | null>(null);
  const searchQuery = signal("");
  const searchSummary = signal("");
  const searchSummaryVisible = signal(false);
  const searchEmptyVisible = signal(false);
  const searchMatches = signal<SearchMatchItem[]>([]);
  const searchCurrent = signal(-1);
  const pageInputValue = signal("1");
  const pageTotalText = signal("of 1");
  const zoomOptions = signal<SelectOption[]>([]);
  const zoomValue = signal("1");
  const statusPageText = signal("—");
  const statusZoomText = signal("100%");
  const emptyVisible = signal(true);
  const emptyMsg = signal("No document open");
  const loadingVisible = signal(false);
  const pageInputFocused = signal(false);

  // ── Toolbar ──────────────────────────────────────────────────────
  const sidebarToggle = new IconButton("list-box", "Show / hide panel").onClick(h.onToggleSidebar);
  const prevBtn = new IconButton("chevron-up", "Previous page (↑)").onClick(h.onPrev);
  const pageInput = new Input()
    .flexNone() // Input defaults to grow(); a Toolbar flex row would stretch it past w(46)
    .w(46)
    .minW(0)
    .h(22)
    .align("center")
    .attr("inputmode", "numeric")
    .attr("aria-label", "Page number")
    .tooltip("Page number")
    .bindValue(pageInputValue)
    .onEnter((v) => h.onPageCommit(v))
    .onBlur((v) => h.onPageCommit(v));
  pageInput.on("focus", () => pageInputFocused.set(true));
  pageInput.on("blur", () => pageInputFocused.set(false));
  const pageTotal = new Label().opacity(0.7).nowrap().bindText(pageTotalText);
  const nextBtn = new IconButton("chevron-down", "Next page (↓)").onClick(h.onNext);
  const zoomOutBtn = new IconButton("minus", "Zoom out (−)").onClick(h.onZoomOut);
  const zoomSelect = new Select([])
    .minW(104)
    .tooltip("Zoom")
    .attr("aria-label", "Zoom")
    .bindOptions(zoomOptions)
    .bindValue(zoomValue)
    .onChange(h.onZoomChange);
  const zoomInBtn = new IconButton("plus", "Zoom in (+)").onClick(h.onZoomIn);
  const findBtn = new IconButton("search", "Find (Ctrl/⌘+F)").onClick(h.onFind);

  const toolbar = new Toolbar()
    .child(sidebarToggle)
    .child(new ToolbarSeparator())
    .child(prevBtn)
    .child(pageInput)
    .child(pageTotal)
    .child(nextBtn)
    .child(new ToolbarSeparator())
    .child(zoomOutBtn)
    .child(zoomSelect)
    .child(zoomInBtn)
    .child(new Box().grow())
    .child(findBtn);

  // ── Sidebar (Pages / Contents / Find) ───────────────────────────────
  const thumbsHostBox = new Box().flexCol().items("center").gap(10).padX(8).padY(12);
  let thumbsHost: Host | null = null;
  thumbsHostBox.hostEl((el) => {
    thumbsHost = el;
  });
  const thumbsPane = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .cls("yore-scroll-thin")
    .child(thumbsHostBox);

  const outlineTree = new Tree().p(4);
  outlineTree.bindVisible(computed(() => outlineNodes.get().length > 0));
  effect(() => {
    outlineTree.nodes(outlineNodes.get()).expanded(outlineExpanded.get()).value(outlineValue.get());
  });
  outlineTree.onSelect((id) => h.onOutlineSelect(id));
  const outlineEmpty = new EmptyState().text("No contents in this document");
  outlineEmpty.bindVisible(computed(() => outlineNodes.get().length === 0));
  const outlinePane = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .cls("yore-scroll-thin")
    .child(outlineTree)
    .child(outlineEmpty);

  const searchField = new SearchField(searchQuery, { placeholder: "Find in document…" });
  // The field's own two-way Signal already keeps searchQuery current on every
  // keystroke (including its built-in clear button) — drive the engine's
  // debounced search off it (same recipe as Atlas's city search).
  searchField.own(effect(() => h.onSearchInput(searchQuery.get())));
  searchField.on("keydown", (e) => {
    const ke = e as Event & { key: string; shiftKey: boolean };
    if (ke.key === "Enter") h.onSearchEnter(ke.shiftKey);
  });
  const searchBar = new Box().flexNone().p(8).child(searchField);
  const searchSummaryLabel = new Label().opacity(0.7).size(13).padX(10).bindText(searchSummary);
  searchSummaryLabel.bindVisible(searchSummaryVisible);
  const resultsBox = each(
    searchMatches,
    (item: SearchMatchItem) => {
      const pageTag = new Span(`p.${item.page + 1}`).flexNone().opacity(0.6).size(13);
      const textEl = new Span(item.before).grow();
      const markEl = new Span(item.match).bg(accent(0.35)).rounded(2);
      const afterEl = new Span(item.after);
      // Deliberately a Button (a real <button>), NOT a ListRow: result rows
      // are keyboard-focusable (Tab + Enter jumps to the match), and ListRow
      // is a plain div with no focus/tabindex support in the toolkit.
      const row = new Button()
        .flexRow()
        .items("center")
        .gap(8)
        .minW(0)
        .borderBottom(fg(0.12))
        .bg("transparent")
        .border("transparent")
        .rounded(0)
        .padX(10)
        .padY(6)
        .color(fg())
        .cursor("pointer")
        .hover((b) => b.bg(fg(0.06)))
        .selected(
          computed(() => searchCurrent.get() === item.k),
          (b) => b.bg(accent(0.18)),
        )
        .child(pageTag)
        .child(new Box().grow().flexRow().child(textEl).child(markEl).child(afterEl))
        .onClick(() => h.onMatchClick(item.k));
      return row;
    },
    new Box().flexCol(),
  );
  const searchEmpty = new EmptyState().text("No matches");
  searchEmpty.bindVisible(searchEmptyVisible);
  const searchPane = new Box()
    .grow()
    .minH(0)
    .flexCol()
    .child(searchBar)
    .child(searchSummaryLabel)
    .child(new Box().grow().minH(0).scrollY().cls("yore-scroll-thin").child(resultsBox))
    .child(searchEmpty);

  const tabbedPane = new TabbedPane(
    [
      { value: "thumbs", label: "Pages" },
      { value: "outline", label: "Contents" },
      { value: "search", label: "Find" },
    ],
    activeTab,
    { variant: "subtle" },
  );
  tabbedPane.pane("thumbs", thumbsPane);
  tabbedPane.pane("outline", outlinePane);
  tabbedPane.pane("search", searchPane);
  // Fires once on mount (with the initial "thumbs") too, matching the
  // classic's own initial switchPanel() call — render-engine.ts's handler is a
  // no-op for that case (it only acts on "search", to focus the field).
  effect(() => h.onTabChange(activeTab.get()));

  // Each pane is `bindVisible`-toggled by `tabbedPane.pane()` above — only
  // one is ever in flow, so a plain flex column (not the classic's
  // absolute-inset stack) is enough; ordinary layout, no positioning needed.
  const panesWrap = new Box()
    .grow()
    .minH(0)
    .flexCol()
    .child(thumbsPane)
    .child(outlinePane)
    .child(searchPane);

  // 223, not 224: the classic sidebar's declared 224px border-box WIDTH
  // included its own 1px borderRight, so the visible content area was
  // really 223px. SplitView's divider is a separate 1px sibling (not a
  // border baked into pane A's box, and it defaults to the same fg(0.18)
  // fill the classic border used), so pane A's own width drops by that
  // 1px to keep the total sidebar-column width pixel-identical to the
  // classic layout (same recipe as help's leftPane -1px).
  const sidebar = new Box().flexCol().minH(0).w(223).flexNone().child(tabbedPane).child(panesWrap);

  // ── Page scroll area (real DOM owned by render-engine.ts) ────────────────
  const scrollHostBox = new Box().grow().relative().scrollY().bg(fg(0.1));
  let scrollHost: Host | null = null;
  scrollHostBox.hostEl((el) => {
    scrollHost = el;
  });

  const emptyOverlay = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(12)
    .bg("var(--bg-window)")
    .z(5);
  emptyOverlay.bindVisible(emptyVisible);
  const emptyMsgLabel = new Label().opacity(0.7).bindText(emptyMsg);
  const openBtn = new Button("Open PDF…").tint().onClick(h.onOpen);
  emptyOverlay.child(emptyMsgLabel).child(openBtn);

  const loadingOverlay = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(12)
    .bg("var(--bg-window)")
    .z(5);
  loadingOverlay.bindVisible(loadingVisible);
  loadingOverlay.child(new Progress().w(180)).child(new Label().opacity(0.7).text("Opening…"));

  const scrollWrap = new Box()
    .grow()
    .minW(0) // flex min-width:auto would pin the pane at the rendered page width,
    // so the sidebar opening never shrinks the scroll host (→ stale fit scale)
    .minH(0)
    .relative()
    .child(scrollHostBox)
    .child(emptyOverlay)
    .child(loadingOverlay);

  // Resizable collapsible rail (gui-apps.md: "sidebars … MUST be a resizable
  // SplitView … never a fixed-width Box + a show/hide toggle"). bindShowA
  // hides pane A AND the divider together, wired to the existing
  // sidebarCollapsed signal (inverted — bindShowA takes a "show" signal, and
  // sidebarCollapsed's true means hidden).
  const main = new SplitView(sidebar, scrollWrap, {
    persistKey: "viewer.sidebar.w",
    min: 150,
    max: 420,
  })
    .grow()
    .minH(0)
    .bindShowA(computed(() => !sidebarCollapsed.get()));

  // ── Status bar ───────────────────────────────────────────────────
  const status = new StatusBar()
    .child(new Label().cls("yore-selectable").bindText(statusPageText))
    .child(new Box().grow())
    .child(new Label().cls("yore-selectable").tabularNums().bindText(statusZoomText));

  const root = new Window(chrome).fill().minH(0).child(toolbar).child(main).child(status);

  return {
    root,
    // `.hostEl()` above fires synchronously, so both are set by now — TS
    // control-flow narrowing doesn't reach across that closure boundary.
    scrollHost: scrollHost!,
    thumbsHost: thumbsHost!,
    sidebarCollapsed,
    activeTab,
    outlineNodes,
    outlineExpanded,
    outlineValue,
    searchQuery,
    searchSummary,
    searchSummaryVisible,
    searchEmptyVisible,
    searchMatches,
    searchCurrent,
    pageInputValue,
    pageTotalText,
    zoomOptions,
    zoomValue,
    statusPageText,
    statusZoomText,
    emptyVisible,
    emptyMsg,
    loadingVisible,
    pageInputFocused,
    focusSearch: () => {
      searchField.focus();
    },
  };
}
