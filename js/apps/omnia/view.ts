// Omnia view (sdk/gui toolkit, DOM-free) — a multimedia reference library:
// a desktop-metaphor take on the 90s reference CD-ROM.
//
// Three-pane layout: a sections sidebar (Encyclopedia, Dictionary, …), a
// results list filtered by the search box, and a reading pane. Section
// logic (index/search/loadEntry over the disc volumes) lives in sections.ts
// (pure); the surrounding data model — Home/section/entry navigation
// history, the Article of the Day picker, list status/hint formatting, and
// the Home splash HTML — lives in store.ts (also pure; see .claude/rules/
// gui-apps.md "Views are UI-only", issue #438 W4). The reading pane's
// content itself — an HtmlView widget rendering rendered corpus/splash HTML
// inside its own nested shadow root, styled by a content-scoped stylesheet —
// lives in content.ts; keyed media hydration and dictionary lookup live in
// reader-host.ts, while HtmlView's renderer owns native realization. This
// file keeps ONLY widget construction, signal wiring, and consuming what
// those modules expose (issue #438).

import {
  RWindow as Window,
  RBox as Box,
  RLabel as Label,
  RSpan as Span,
  RStatusBar as StatusBar,
  RGhostButton as GhostButton,
  RListRow as ListRow,
  RInput as Input,
  RNavGroup as NavGroup,
  RToolbar as Toolbar,
  RVirtualList as VirtualList,
  Segmented,
  RSidebar as Sidebar,
  RSplitView as SplitView,
  type RSidebarGroup as SidebarGroup,
  autoLength,
  fr,
  px,
  rForeground as fg,
  rTransparent,
  rWindow,
} from "../../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { isMobile } from "../../mobile.ts";
import {
  LETTERS,
  buildSections,
  corpusBase,
  corpusInstalled,
  type Entry,
  type Section,
} from "./sections.ts";
import { CancelError } from "../../packages/install.ts";
import { createReaderHost } from "./reader-host.ts";
import { createOmniaContent, homeSplashHtml } from "./content.ts";
import {
  createOmniaHistory,
  pickOfTheDay,
  sectionSupportsFullText,
  FULL_TEXT_UNAVAILABLE_HINT,
  searchingFullTextStatus,
  fullTextFallbackStatus,
  listStatus,
  listHint,
  type HistoryView,
} from "./store.ts";

export interface OmniaView {
  /** Post-show hook: install the corpus disc and refresh Home once mounted. */
  onShown(): void;
  dispose(): void;
}

function omniaView(cx: ViewCx): { root: Window; onShown(): void } {
  const SECTIONS = buildSections();
  const byKey = new Map(SECTIONS.map((s) => [s.key, s]));
  const encyclopedia = byKey.get("encyclopedia")!;

  // The section the search box / results list act on. `mode` decides whether
  // the reader shows the Home landing or a section entry.
  let active: Section = encyclopedia;
  const modeSig = signal<"home" | "section">("home");
  const railValue = signal("home");
  const selectedId = signal<string | null>(null);
  const activeLetter = signal("A"); // which letter the browse list is showing
  const searchMode = signal<"titles" | "fulltext">("titles"); // encyclopedia only
  const query = signal(""); // mirrors the search input for the letter strip
  const status = signal("Loading…");
  const items = signal<Entry[]>([]);
  const hintText = signal("");
  const hintShown = signal(false);
  const canBack = signal(false);
  const canForward = signal(false);
  let reqToken = 0; // guards against out-of-order async renders
  let listToken = 0; // guards async (full-text) list renders

  // Browser-style navigation history. User actions record a view;
  // Back/Forward replay one without re-recording (guarded internally by
  // omniaHistory while a go() replay is in flight).
  const omniaHistory = createOmniaHistory();

  // ── Search box ──────────────────────────────────────────────────────
  const searchInput = new Input({ bare: true })
    .grow()
    .autocomplete("off")
    .spellcheck(false)
    .placeholder("Search…");
  function setQuery(v: string): void {
    searchInput.value(v);
    query.set(v);
  }
  searchInput.onInput((v) => {
    query.set(v);
    // Typing from Home drops into the Encyclopedia search.
    if (modeSig.get() === "home") {
      if (!v.trim()) return;
      modeSig.set("section");
      active = encyclopedia;
      railValue.set(active.key);
      ++reqToken;
      host.clearEntry();
      content.showEmpty();
    }
    void renderList();
  });

  // ── Nav buttons ─────────────────────────────────────────────────────
  // Standard toolbar buttons (ToolButton = the shared .yore-toolbar-btn face);
  // base.css's [disabled] rule supplies the dimmed/inert treatment.
  const navGroup = new NavGroup({
    back: {
      icon: "chevron-left",
      tooltip: "Back (Alt+←)",
      enabled: canBack,
      onClick: () => void go(-1),
    },
    forward: {
      icon: "chevron-right",
      tooltip: "Forward (Alt+→)",
      enabled: canForward,
      onClick: () => void go(1),
    },
    home: { tooltip: "Home (Alt+Home)", onClick: () => goHome() },
  });

  const toolbar = new Toolbar().child(navGroup).child(searchInput);

  // ── Sidebar ─────────────────────────────────────────────────────────
  // Mobile keeps the 3-pane grid (`.omnia-main`) stacked vertically, so its
  // rail still needs its own CSS border; desktop's rail is a SplitView pane
  // whose divider replaces that border (see the `main` assembly below).
  const MOBILE = isMobile();
  const groups: SidebarGroup[] = [
    { items: [{ id: "home", label: "Home" }] },
    { header: "Library", items: SECTIONS.map((s) => ({ id: s.key, label: s.label })) },
  ];
  const sidebar = new Sidebar(groups, railValue, {
    onChange: (value) => void selectSection(value),
  })
    .wFull()
    .hFull()
    .scrollY()
    .minH(0);
  if (MOBILE) sidebar.borderRight(fg(0.15));
  else sidebar.noBorder();

  // ── List column: scope toggle, A–Z strip, virtual list ──────────────

  // Titles ↔ Full text scope toggle (issue #287) — the Segmented widget's
  // pill variant, bound straight to `searchMode` (the buttons now reflect a
  // programmatic mode reset immediately — the classic delayed the face until
  // the next render, a quirk not worth keeping). Always visible; on Home the
  // collapsed 0-width middle column hides it anyway.
  const scopeRow = new Segmented(
    [
      { value: "titles" as const, label: "Titles" },
      { value: "fulltext" as const, label: "Full text" },
    ],
    searchMode,
    { variant: "pill", onChange: () => void renderList() },
  )
    .flexNone()
    .padX(4)
    .padT(4)
    .padB(0);

  // The A–Z (+ '#') jump strip. Browsing a letter shows ALL of its entries
  // (the list is virtualized, so size is a non-issue).
  // Which letter shows the selected face — set from renderList only (the
  // classic updateLetters ran there), so nothing is highlighted until the
  // first list render. null = no selection (searching, or pre-render).
  const selectedLetter = signal<string | null>(null);
  const letters = new Box()
    .flexRow()
    .items("stretch") // classic default (no align-items on the strip)
    .flexWrap("wrap")
    .flexNone()
    .gap(1)
    .p(4)
    .borderBottom(fg(0.15));
  for (const L of LETTERS) {
    letters.child(
      new GhostButton()
        .text(L)
        .growAuto()
        .minW(18)
        .padY(1)
        .padX(0)
        .size(13)
        .lineHeight(1.2)
        .noBorder()
        .bg(rTransparent())
        .color(fg(0.7))
        .cursor("pointer")
        .hover((s) => s.bg(fg(0.1)))
        .selectedSolid(computed(() => selectedLetter.get() === L))
        .onClick(() => {
          setQuery("");
          activeLetter.set(L);
          void renderList();
        }),
    );
  }

  // ListRow (sdk/gui/toolkit.ts) is the canonical selectable-row recipe —
  // flexRow + centered items + 8px gap + 6px/10px padding + pointer cursor +
  // the standard hover(accent(0.1))/selected(accent(0.2)) washes. The hand-
  // rolled row this replaced had drifted from that archetype (padY 4 not 6,
  // a bespoke fg(0.06) hover/border-bottom instead of the shared accent
  // washes, accent(0.25) instead of accent(0.2) for selected) — converging
  // onto ListRow is the fix, not something to preserve.
  const vlist = new VirtualList(
    items,
    {
      estimateSize: 26,
      key: (entry) => entry.id ?? entry.word ?? entry.label,
    },
    (entry) =>
      new ListRow({
        selected: computed(() => selectedId.get() === (entry.get().id ?? entry.get().word)),
        onClick: () => void openEntry(entry.get()),
        borderBottom: true,
      })
        .h(26)
        .boxBorder()
        .lineHeight(px(17))
        .ellipsis()
        .child(new Span().bindText(computed(() => entry.get().label)).ellipsis()),
  ).grow();
  const hint = new Box().p(10).color(fg(0.6)).italic().bindText(hintText).bindVisible(hintShown);
  vlist.child(hint);

  const listCol = new Box()
    .flexCol()
    .minH(0)
    // DELIBERATE divergence from the classic: clip the column so the A–Z
    // strip doesn't bleed over the Home splash when the middle column
    // collapses to 0 width (a long-standing classic-app glitch).
    .clip()
    // Bound (not static) so the border drops on Home, where the list
    // column collapses to 0 width.
    .bindBorderRight(computed(() => (modeSig.get() === "home" ? null : fg(0.15))))
    .child(scopeRow)
    .child(letters)
    .child(vlist);

  // ── Reader pane ─────────────────────────────────────────────────────
  // content.ts owns the HtmlView + empty-placeholder pane; this view only
  // composes it and gives reader-host.ts value-only resource and dictionary
  // work; the renderer owns image realization, word hit-testing, and popovers.
  let host!: ReturnType<typeof createReaderHost>;
  const content = createOmniaContent({
    onSection: (key: string) => void selectSection(key),
    onRandom: () => void openRandom(),
    onXref: (title: string) => void openXref(title),
    onInstallFigures: () => void host.installFigures(reqToken),
  });
  host = createReaderHost(content.webview, {
    lookup: (word: string) => byKey.get("dictionary")!.lookup!(word),
    isCurrent: (token: number) => token === reqToken,
    activeKey: () => active.key,
    isHome: () => modeSig.get() === "home",
  });

  // Desktop: the rail is a resizable SplitView pane (persisted width); the
  // list|reader boundary is a grid, NOT a SplitView — the list column
  // deliberately collapses to 0 width on Home, and a draggable divider would
  // fight that collapse. Mobile stacks all three panes in one grid column and
  // never adopts SplitView (it forces `display:flex` inline, which a
  // row-stacking layout can't override). listCol's border-right is reactive
  // retained border binding above and drops on Home for both layouts.
  const isHome = computed(() => modeSig.get() === "home");
  let main: Box;
  if (MOBILE) {
    // The 3 panes always stack in a single column regardless of Home/section
    // (the classic app's mobile layout behaved the same — one 1fr column for
    // both states), so there's nothing to toggle here.
    main = new Box()
      .grow()
      .minH(0)
      .gridTracks([fr(1)])
      .gridRows([autoLength(), autoLength(), fr(1)])
      .child(sidebar)
      .child(listCol)
      .child(content.pane);
  } else {
    // 169 (not 170) + the SplitView's 1px divider = the classic's 170px rail
    // column, so the list|reader boundary lands at the same x as before —
    // the divider replaces the rail's border-right, not adds to it.
    const railPane = sidebar.flexNone().w(169).minW(0);
    const restPane = new Box()
      .grow()
      .minW(0)
      .minH(0)
      .bindGridTracks(computed(() => (isHome.get() ? [px(0), fr(1)] : [px(240), fr(1)])))
      .child(listCol)
      .child(content.pane);
    main = new SplitView(railPane, restPane, {
      persistKey: "omnia.sidebar.w",
      min: 120,
      max: 320,
    })
      .grow()
      .minH(0);
  }

  const statusbar = new StatusBar().flexNone().child(new Label().bindText(status));

  const root = new Window(cx.chrome)
    .fill()
    .bg(rWindow())
    .child(toolbar)
    .child(main)
    .child(statusbar);

  // ── List rendering ──────────────────────────────────────────────────

  async function renderList(): Promise<void> {
    const q = query.get().trim();
    selectedLetter.set(q ? null : activeLetter.get());
    const fullText = !!q && sectionSupportsFullText(active) && searchMode.get() === "fulltext";
    const token = ++listToken;

    let results: Entry[];
    if (fullText) {
      status.set(searchingFullTextStatus(q));
      const r = await active.searchFull!(q);
      if (token !== listToken) return; // superseded by a newer keystroke
      if (r === null) {
        // This disc predates the full-text index — fall back to titles and
        // tell the user why.
        searchMode.set("titles");
        results = active.search(q);
        hintShown.set(results.length === 0);
        hintText.set(FULL_TEXT_UNAVAILABLE_HINT);
        items.set(results);
        status.set(fullTextFallbackStatus(results.length, q));
        return;
      }
      results = r;
    } else {
      results = q ? active.search(q) : active.browse(activeLetter.get());
    }
    if (token !== listToken) return;

    items.set(results);
    const hint = listHint({ results, query: q, fullText, sectionHint: active.hint });
    hintShown.set(hint.shown);
    hintText.set(hint.text);
    status.set(
      listStatus({
        results,
        query: q,
        fullText,
        letter: activeLetter.get(),
        sectionLabel: active.label,
      }),
    );
  }

  async function openEntry(entry: Entry): Promise<void> {
    modeSig.set("section");
    selectedId.set(entry.id ?? entry.word ?? null);
    const token = ++reqToken;
    const { title, html } = await active.loadEntry(entry);
    if (token !== reqToken) return; // superseded
    const document = host.prepareEntry(html);
    content.loadEntry(title, document.html, document.resources);
    host.hydrateEntry(token, document);
    recordView({ type: "entry", sectionKey: active.key, entry });
  }

  async function openXref(title: string): Promise<void> {
    await encyclopedia.ensureIndex();
    const entry = encyclopedia.resolveXref!(title);
    if (!entry) return;
    modeSig.set("section");
    active = encyclopedia;
    railValue.set(active.key);
    setQuery("");
    void renderList();
    void openEntry(entry);
  }

  // ── Navigation history ──────────────────────────────────────────────
  function recordView(view: HistoryView): void {
    if (omniaHistory.record(view)) updateNavButtons();
  }

  function updateNavButtons(): void {
    canBack.set(omniaHistory.canBack());
    canForward.set(omniaHistory.canForward());
  }

  async function applyView(view: HistoryView): Promise<void> {
    if (view.type === "home") {
      await renderHome();
    } else if (view.type === "section") {
      await selectSection(view.key);
    } else if (view.type === "entry") {
      modeSig.set("section");
      active = byKey.get(view.sectionKey) ?? encyclopedia;
      railValue.set(active.key);
      setQuery("");
      await active.ensureIndex();
      void renderList();
      await openEntry(view.entry);
    }
  }

  async function go(delta: number): Promise<void> {
    const view = omniaHistory.go(delta);
    if (!view) return;
    omniaHistory.setRestoring(true);
    try {
      await applyView(view);
    } finally {
      omniaHistory.setRestoring(false);
    }
    updateNavButtons();
  }

  async function selectSection(key: string): Promise<void> {
    if (key === "home") {
      selectedId.set(null);
      setQuery("");
      await renderHome();
      return;
    }
    modeSig.set("section");
    active = byKey.get(key) ?? SECTIONS[0];
    railValue.set(active.key);
    selectedId.set(null);
    searchMode.set("titles");
    setQuery("");
    ++reqToken;
    host.clearEntry();
    content.showEmpty();
    status.set(`Loading ${active.label}…`);
    await active.ensureIndex();
    void renderList();
    recordView({ type: "section", key: active.key });
  }

  function goHome(): void {
    if (modeSig.get() !== "home") void selectSection("home");
  }

  async function renderHome(): Promise<void> {
    modeSig.set("home");
    railValue.set("home");
    ++reqToken;
    host.clearEntry();

    // Don't trigger the Setup wizard from the Contents splash — only surface
    // the Article of the Day if the disc is already installed.
    const idx = (await corpusInstalled()) ? await encyclopedia.ensureIndex() : [];
    const aotd = idx.length ? pickOfTheDay(idx) : null;

    content.loadHome(homeSplashHtml(idx.length, aotd));
    status.set("Contents");
    recordView({ type: "home" });
  }

  async function openRandom(): Promise<void> {
    const idx = await encyclopedia.ensureIndex();
    if (!idx.length) return;
    const pick = idx[Math.floor(Math.random() * idx.length)];
    modeSig.set("section");
    active = encyclopedia;
    railValue.set(active.key);
    setQuery("");
    void renderList();
    void openEntry(pick);
  }

  // Alt+←/→/Home are named actions (so scripting can dispatch them too);
  // the Escape-dismisses-popover branch needs the live "is a popover open?"
  // check the keymap's chord table can't express, so the actual key routing
  // stays a single raw chrome.onKey handler — `win.setKeyHandler` is a
  // one-slot seam (js/window-manager/index.js), so a separate `cx.bindKeys`
  // call here would silently steal it back from this handler (or vice
  // versa) rather than composing with it.
  cx.action("nav-back", () => void go(-1));
  cx.action("nav-forward", () => void go(1));
  cx.action("nav-home", () => goHome());
  cx.chrome.onKey((e) => {
    if (e.key === "Escape" && host.hasPopover()) {
      host.closePopover();
      return true;
    }
    if (!e.alt || e.ctrl || e.meta) return false;
    if (e.key === "ArrowLeft") return cx.dispatch("nav-back");
    if (e.key === "ArrowRight") return cx.dispatch("nav-forward");
    if (e.key === "Home") return cx.dispatch("nav-home");
    return false;
  });

  // Install the corpus disc on launch rather than deferring to the first
  // click. Once it's mounted, re-render Home so the Article of the Day
  // appears. A user cancel (CancelError) is expected — leave the splash as
  // the offline "Contents" view; a later action retries via corpusBase().
  function onShown(): void {
    corpusBase().then(
      () => {
        if (cx.chrome.visible.get() && modeSig.get() === "home") void renderHome();
      },
      (err: unknown) => {
        if (!(err instanceof CancelError)) console.error(err);
      },
    );
  }

  void renderHome();

  return { root, onShown };
}

export function buildOmniaView(chrome: WindowChrome): OmniaView {
  return mountView(chrome, omniaView);
}
