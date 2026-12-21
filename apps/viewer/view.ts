// Viewer's window — toolbar, the Pages/Contents/Find dock panels, and the
// pages — built on the sdk/gui toolkit. PdfPages owns the document;
// this app owns the thumbnails, toolbar, outline tree, search results and overlays,
// reactive off the signals this file returns, which engine.ts writes.

import {
  Button,
  Command,
  ToolbarItem,
  Input,
  Select,
  PdfPages,
  each,
  SearchField,
  Tree,
  StatusBar,
  EmptyState,
  Progress,
  effect,
  computed,
  signal,
  accentColor as accent,
  backgroundColor as background,
  foregroundColor as fg,
  transparentColor as transparent,
  type Window,
  type Signal,
  type TreeNode,
  type DockTree,
  type SelectOption,
  Box,
  DockLayout,
  closePanel,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  Style,
  Text,
  Color,
  run,
} from "../../sdk/gui/toolkit.ts";
import { mountView } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { PdfThumbnails } from "./thumbnails.ts";

/** How much of the text before a Find match its row shows. */
const LEAD_CHARS = 14;

/** The panels' default column: the old sidebar's width. */
const PANEL_COLUMN_PX = 224;

/** Pages, Contents and Find tabbed together left of the pages, as the
 *  sidebar was. */
const VIEWER_DEFAULT_LAYOUT = dockLayout(
  dockSplit("x", [dockTabs(["thumbs", "outline", "search"]), dockCenter()], [PANEL_COLUMN_PX, 1]),
);
const VIEWER_MOBILE_LAYOUT = ["thumbs", "outline", "search"].reduce(
  (layout, panel) => closePanel(layout, panel),
  VIEWER_DEFAULT_LAYOUT,
);

export interface SearchMatchItem {
  k: number;
  page: number;
  before: string;
  match: string;
  after: string;
}

export interface ViewerViewHandlers {
  onPrev: () => void;
  onNext: () => void;
  onFirst: () => void;
  onLast: () => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFind: () => void;
  onOpen: () => void;
  onPageCommit: (raw: string) => void;
  onZoomChange: (value: string) => void;
  onOutlineSelect: (id: string) => void;
  onSearchInput: (value: string) => void;
  onSearchEnter: (shift: boolean) => void;
  onMatchClick: (k: number) => void;
}

export interface ViewerViewHandle {
  root: Window;
  pages: PdfPages;
  dock: DockLayout;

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

  /** True while the page-number field is being edited — engine.ts must not
   *  clobber it mid-type (mirrors the classic's `activeElement !== input`
   *  guard). */
  pageInputFocused: Signal<boolean>;

  /** Focus the Find field — engine.ts calls this when Find is opened, and
   *  the view when the Find panel comes to the front. */
  focusSearch(): void;
}

function viewerView(window: Window, h: ViewerViewHandlers): ViewerViewHandle {
  const mobile = isMobile();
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

  // ── Commands and the toolbar slot ───────────────────────────────────
  // Every key the old window handler owned is a chord on a command now, so
  // each key has one handler. The old handler ignored Shift, so each page
  // key has a Shift twin. The plain chords (arrows, Home/End, +/-) do
  // not fire while the page-number field has the focus; the ⌘/Ctrl ones do.
  const commands = [
    new Command("viewer.previous-page", "Previous Page")
      .icon("chevron-up")
      .group("Go")
      .shortcut("arrowleft", "pageup", "shift+arrowleft", "shift+pageup")
      .onRun(h.onPrev),
    new Command("viewer.next-page", "Next Page")
      .icon("chevron-down")
      .group("Go")
      .shortcut("arrowright", "pagedown", "shift+arrowright", "shift+pagedown")
      .onRun(h.onNext),
    new Command("viewer.first-page", "First Page")
      .icon("arrow-bar-up")
      .group("Go")
      .shortcut("home", "shift+home")
      .onRun(h.onFirst),
    new Command("viewer.last-page", "Last Page")
      .icon("arrow-bar-down")
      .group("Go")
      .shortcut("end", "shift+end")
      .onRun(h.onLast),
    new Command("viewer.zoom-in", "Zoom In")
      .icon("plus")
      .group("View")
      .shortcut("+", "=", "mod++", "mod+=")
      .onRun(h.onZoomIn),
    new Command("viewer.zoom-out", "Zoom Out")
      .icon("minus")
      .group("View")
      .shortcut("-", "mod+-")
      .onRun(h.onZoomOut),
    new Command("viewer.fit-width", "Fit Width")
      .icon("arrows-horizontal")
      .group("View")
      .onRun(() => {
        h.onZoomChange("fit-width");
      }),
    new Command("viewer.find", "Find…")
      .icon("search")
      .group("Edit")
      .shortcut("mod+f")
      .onRun(h.onFind),
    new Command("viewer.open", "Open PDF…").group("File").onRun(h.onOpen),
  ];
  for (const command of commands) window.addCommand(command);
  // No title rows of its own: Open PDF… is the document's Open (doc.open),
  // so it is reached through search and the palette's File page.
  window.titleCommands([]);

  // The page field with its "of N", and the zoom list, are widgets, so they
  // are toolbar items.
  const pageInput = new Input()
    .flexNone() // Input defaults to grow(); a Toolbar flex row would stretch it past w(46)
    .w(mobile ? 52 : 46)
    .minW(0)
    .h(mobile ? 34 : 22)
    .minH(mobile ? 34 : 22)
    .align("center")
    .inputMode("numeric")
    .ariaLabel("Page number")
    .tooltip("Page number")
    .bindValue(pageInputValue)
    .onEnter((v) => {
      h.onPageCommit(v);
    })
    .onBlur((v) => {
      h.onPageCommit(v);
    });
  pageInput.onFocus(() => {
    pageInputFocused.set(true);
  });
  pageInput.onBlur(() => {
    pageInputFocused.set(false);
  });
  const pageTotal = new Text().opacity(0.7).nowrap().bindText(pageTotalText);
  const zoomSelect = new Select([])
    .minW(mobile ? 96 : 104)
    .minH(mobile ? 34 : 0)
    .tooltip("Zoom")
    .ariaLabel("Zoom")
    .bindEntries(zoomOptions)
    .bindValue(zoomValue)
    .onChange(h.onZoomChange);
  window.addToolbarItem(
    new ToolbarItem("viewer.page", "Page")
      .icon("file")
      .content(
        new Box().flexNone().flexRow().items("center").gap(4).child(pageInput).child(pageTotal),
      ),
  );
  window.addToolbarItem(
    new ToolbarItem("viewer.zoom", "Zoom").icon("arrows-horizontal").content(zoomSelect),
  );
  if (mobile) {
    const mobileZoomBtn = (label: string, aria: string, onClick: () => void) =>
      new Button(label)
        .look("tool")
        .focusOnPress(false)
        .minW(36)
        .minH(34)
        .padX(8)
        .ariaLabel(aria)
        .onClick(onClick);
    window.addToolbarItem(
      new ToolbarItem("viewer.mobile-zoom", "Zoom Controls").icon("arrows-horizontal").content(
        new Box()
          .flexNone()
          .flexRow()
          .items("center")
          .gap(4)
          .child(mobileZoomBtn("−", "Zoom out", h.onZoomOut))
          .child(
            mobileZoomBtn("Fit", "Fit width", () => {
              h.onZoomChange("fit-width");
            }),
          )
          .child(mobileZoomBtn("+", "Zoom in", h.onZoomIn)),
      ),
    );
  }
  window.toolbar(
    mobile
      ? [
          "viewer.previous-page",
          "viewer.page",
          "viewer.next-page",
          "separator",
          "viewer.mobile-zoom",
          "viewer.zoom",
          "flexible-space",
          "viewer.find",
        ]
      : [
          "viewer.previous-page",
          "viewer.page",
          "viewer.next-page",
          "separator",
          "viewer.zoom-out",
          "viewer.zoom",
          "viewer.zoom-in",
          "flexible-space",
          "viewer.find",
        ],
    { id: "main" },
  );

  // ── Panels (Pages / Contents / Find) ────────────────────────────────
  const pages = new PdfPages().grow();
  const thumbsPane = new PdfThumbnails(pages).grow();

  const outlineTree = new Tree().p(4).grow().minH(0);
  outlineTree.bindVisible(computed(() => outlineNodes.get().length > 0));
  effect(() => {
    outlineTree
      .nodes(outlineNodes.get())
      .expanded([...outlineExpanded.get()])
      .value(outlineValue.get());
  });
  outlineTree.onSelect((id) => {
    h.onOutlineSelect(id);
  });
  const outlineEmpty = new EmptyState("No contents in this document", {
    variant: "padded-overlay",
  });
  outlineEmpty.bindVisible(computed(() => outlineNodes.get().length === 0));
  // The tree scrolls itself, so its focus ring stays at the pane's edge.
  const outlinePane = new Box().flexCol().grow().minH(0).relative().child(outlineTree);
  outlinePane.child(outlineEmpty);

  const searchField = new SearchField({ placeholder: "Find in document…" })
    .bindValue(searchQuery)
    .onInput((value) => {
      searchQuery.set(value);
    });
  // The field's own two-way Signal already keeps searchQuery current on every
  // keystroke (including its built-in clear button) — drive the engine's
  // debounced search off it (same recipe as Atlas's city search).
  searchField.own(
    effect(() => {
      h.onSearchInput(searchQuery.get());
    }),
  );
  searchField.onKeys((key) => {
    if (key.kind === "down" && key.key === "Enter") h.onSearchEnter(key.shift);
  });
  const searchBar = new Box().flexNone().p(8).child(searchField);
  const searchSummaryLabel = new Text().opacity(0.7).size(13).padX(10).bindText(searchSummary);
  searchSummaryLabel.bindVisible(searchSummaryVisible);
  const resultsBox = each(
    searchMatches,
    (item: SearchMatchItem) => {
      const pageTag = new Text(`p.${String(item.page + 1)}`)
        .style("inline")
        .flexNone()
        .opacity(0.6)
        .size(13);
      // One line of runs: a little of what comes before, the match marked
      // in place, then what follows, cut with an ellipsis.
      const lead =
        item.before.length > LEAD_CHARS ? `…${item.before.slice(-LEAD_CHARS)}` : item.before;
      const snippet = new Text(lead, run(item.match).background(Color.accent, 0.35), item.after)
        .grow()
        .minW(0)
        .textAlign("left")
        .nowrap()
        .ellipsis();
      // Deliberately a Button (a real <button>), NOT a ListRow: result rows
      // are keyboard-focusable (Tab + Enter jumps to the match), and ListRow
      // is a plain div with no focus/tabindex support in the toolkit.
      const row = new Button()
        .flexRow()
        .items("center")
        .gap(8)
        .minW(0)
        .borderBottom(fg(0.12))
        .background(transparent())
        .border(transparent())
        .rounded(0)
        .padX(10)
        .padY(6)
        .foreground(fg())
        .cursor("pointer")
        .hover(new Style().background(fg(0.06)))
        .bindSelected(computed(() => searchCurrent.get() === item.k))
        .selectedStyle(new Style().background(accent(0.18)))
        .child(pageTag)
        .child(snippet)
        .onClick(() => {
          h.onMatchClick(item.k);
        });
      return row;
    },
    new Box().flexCol(),
  );
  const searchEmpty = new EmptyState("No matches", { variant: "padded-overlay" });
  searchEmpty.bindVisible(searchEmptyVisible);
  const searchPane = new Box()
    .grow()
    .minH(0)
    .flexCol()
    .child(searchBar)
    .child(searchSummaryLabel)
    .child(new Box().grow().minH(0).scrollY().child(resultsBox));
  searchPane.child(searchEmpty);

  // ── Page scroll area ────────────────────────────────────────────────
  const emptyOverlay = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(12)
    .background(background())
    .z(5);
  emptyOverlay.bindVisible(emptyVisible);
  const emptyMsgLabel = new Text().opacity(0.7).bindText(emptyMsg);
  const openBtn = new Button("Open PDF…").tint().onClick(h.onOpen);
  emptyOverlay.child(emptyMsgLabel).child(openBtn);

  const loadingOverlay = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(12)
    .background(background())
    .z(5);
  loadingOverlay.bindVisible(loadingVisible);
  loadingOverlay.child(new Progress().w(180));
  loadingOverlay.child(new Text().opacity(0.7).text("Opening…"));

  const scrollWrap = new Box()
    .grow()
    .minW(0) // flex min-width:auto would pin the pane at the rendered page width,
    // so the sidebar opening never shrinks the scroll host (→ stale fit scale)
    .minH(0)
    .relative()
    // A column, so the pages grow to the pane's height and scroll inside it
    // (in a block they took their content's height and never scrolled).
    .flexCol()
    .child(pages)
    .child(emptyOverlay)
    .child(loadingOverlay);

  // The panels dock, tab, float and auto-hide like Burst's; Panels▾ at the
  // end of the status bar opens a closed one.
  const dock = new DockLayout({
    persistKey: mobile ? "viewer.dock.mobile" : "viewer.dock",
    defaultLayout: mobile ? VIEWER_MOBILE_LAYOUT : VIEWER_DEFAULT_LAYOUT,
  })
    .panel({ id: "thumbs", title: "Pages", minWidth: 150, content: thumbsPane })
    .panel({ id: "outline", title: "Contents", minWidth: 150, content: outlinePane })
    .panel({ id: "search", title: "Find", minWidth: 150, content: searchPane })
    .floating()
    .center(scrollWrap)
    .grow()
    .minW(0)
    .minH(0);

  // Bringing Find to the front puts the caret in its field, wherever the
  // panel is (a tab click, a float, View ▸ Find).
  let findInFront = isFindInFront(dock);
  dock.onLayoutChange(() => {
    const now = isFindInFront(dock);
    if (now && !findInFront) setTimeout(() => searchField.focus(), 0);
    findInFront = now;
  });

  // ── Status bar ───────────────────────────────────────────────────
  const status = new StatusBar()
    .child(new Text().selectable().bindText(statusPageText))
    .child(new Box().grow())
    .child(new Text().selectable().tabularNums().bindText(statusZoomText))
    .child(dock.panelsButton());

  const root = window;
  root.fill().minH(0).child(dock).child(status);

  return {
    root,
    pages,
    dock,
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

/** Whether Find is shown in front: its float, or the active tab of its
 *  docked group (a slide-out takes focus itself). */
function isFindInFront(dock: DockLayout): boolean {
  const value = dock.value();
  if (value.hidden.includes("search")) return false;
  if (value.floating.some((f) => f.panel === "search")) return true;
  return activeIn(value.root, "search");
}

function activeIn(node: DockTree, panel: string): boolean {
  if (node.kind === "tabs") return node.active === panel;
  if (node.kind === "split") return node.children.some((child) => activeIn(child, panel));
  return false;
}

export function buildViewerView(window: Window, h: ViewerViewHandlers): ViewerViewHandle {
  return mountView(window, () => viewerView(window, h)).handle;
}
