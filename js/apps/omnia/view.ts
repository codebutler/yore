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
// content itself — a WebView widget rendering rendered corpus/splash HTML
// inside its own nested shadow root, styled by a content-scoped stylesheet —
// lives in content.ts; its raw-DOM work (figure hydration, the definition
// popover, dblclick word lookup) lives in reader-host.js. This file keeps
// ONLY widget construction, signal wiring, and consuming what those modules
// expose (issue #438).

import {
  Window,
  Box,
  Label,
  Span,
  Icon,
  Input,
  StatusBar,
  Toolbar,
  ToolButton,
  GhostButton,
  ListRow,
  Sidebar,
  SplitView,
  type SidebarGroup,
  signal,
  computed,
  bindWidget,
  virtualList,
  accent,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { isMobile } from "../../mobile.js";
import {
  LETTERS,
  buildSections,
  corpusBase,
  corpusInstalled,
  type Entry,
  type Section,
} from "./sections.ts";
import { CancelError } from "../../packages/install.js";
import { createReaderHost } from "./reader-host.js";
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
  const activeKeySig = signal(active.key); // mirrors `active` for the sidebar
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
    .attr("autocomplete", "off")
    .attr("spellcheck", "false")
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
      activeKeySig.set(active.key);
      content.showEmpty();
    }
    void renderList();
  });

  // ── Nav buttons ─────────────────────────────────────────────────────
  // Standard toolbar buttons (ToolButton = the shared .cb-toolbar-btn face);
  // base.css's [disabled] rule supplies the dimmed/inert treatment.
  const navBtn = (icon: string, tip: string) => new ToolButton().tooltip(tip).child(new Icon(icon));
  const backBtn = navBtn("chevron-left", "Back (Alt+←)")
    .bindAttr(
      "disabled",
      computed(() => (canBack.get() ? null : "")),
    )
    .onClick(() => void go(-1));
  const fwdBtn = navBtn("chevron-right", "Forward (Alt+→)")
    .bindAttr(
      "disabled",
      computed(() => (canForward.get() ? null : "")),
    )
    .onClick(() => void go(1));
  const homeBtn = navBtn("home", "Home (Alt+Home)").onClick(() => goHome());

  const toolbar = new Box()
    .flexRow()
    .gap(8)
    .padY(6)
    .padX(8)
    .borderBottom(fg(0.15))
    .flexNone()
    .child(new Toolbar().flexNone().child(backBtn).child(fwdBtn).child(homeBtn))
    .child(searchInput);

  // ── Sidebar ─────────────────────────────────────────────────────────
  // Mobile keeps the 3-pane grid (`.omnia-main`) stacked vertically, so its
  // rail still needs its own CSS border; desktop's rail is a SplitView pane
  // whose divider replaces that border (see the `main` assembly below).
  const MOBILE = isMobile();
  const sidebar = bindWidget(() => {
    const mode = modeSig.get();
    const ak = activeKeySig.get();
    const groups: SidebarGroup[] = [
      { items: [{ id: "home", label: "Home" }] },
      { header: "Library", items: SECTIONS.map((s) => ({ id: s.key, label: s.label })) },
    ];
    // Throwaway signal — just seeds the initial [active] highlight; the real
    // pick logic runs off `onChange` (fires on every click, even a re-click,
    // matching the classic's unconditional sidebar-change → selectSection,
    // which resets the list/search back to defaults even on a re-click).
    const railValue = signal(mode === "home" ? "home" : ak);
    const rail = new Sidebar(groups, railValue, { onChange: (v) => void selectSection(v) })
      .wFull()
      .h("100%")
      .scrollY();
    // cb-sidebar's own component CSS always paints a 1px border-right
    // (css/cb-sidebar.css); the classic app overrode its color via an
    // inline .borderRight(fg(0.15)) rather than removing it. On desktop the
    // SplitView divider is that boundary line — .noBorder() kills the
    // component's built-in border so there isn't a second (1px-narrower-
    // content) line underneath it. Mobile keeps the classic override as-is.
    if (MOBILE) rail.borderRight(fg(0.15));
    else rail.noBorder();
    return rail;
  }).minH(0);

  // ── List column: scope toggle, A–Z strip, virtual list ──────────────

  // Titles ↔ Full text scope toggle (issue #287) — shown only for the
  // Encyclopedia section.
  // The VISIBLE scope selection updates only where the classic called
  // updateScope (renderList) — switching sections resets `searchMode`
  // immediately but the buttons keep their old face until the next render.
  const scopeSel = signal<"titles" | "fulltext">("titles");
  const scopeBtn = (label: string, key: "titles" | "fulltext", last: boolean) => {
    // GhostButton (minW reset to 0) — every property the classic bare
    // <button> painted with is set explicitly below, overriding the
    // component's own defaults; base.css's element-selector `button{}`
    // rule (font-family/letter-spacing) still applies underneath.
    const b = new GhostButton(label)
      .grow()
      .padY(2)
      .padX(0)
      .size(13)
      .lineHeight(1.2)
      .border(fg(0.2))
      .bg("transparent")
      .color(fg(0.7))
      .cursor("pointer")
      .rounded(last ? "0 3px 3px 0" : "3px 0 0 3px")
      .hover((s) => s.bg(fg(0.1)))
      .selected(
        computed(() => scopeSel.get() === key),
        (s) => s.bg(accent(0.85)).color("rgb(var(--bg-window))"),
      )
      // Border-color tracks selection separately from the shorthand so the
      // last button's removed left border survives the selected state (the
      // classic .is-selected rule set border-color only).
      .bindStyle(
        "border-color",
        computed(() => (scopeSel.get() === key ? accent(0.85) : fg(0.2))),
      )
      .onClick(() => {
        if (searchMode.get() === key) return;
        searchMode.set(key);
        void renderList();
      });
    if (last) b.borderLeft("transparent", 0);
    return b;
  };
  // ALWAYS visible — bug-compatible with the classic: its updateScope toggled
  // the `hidden` attribute, but `.omnia-scope { display: flex }` (an author
  // rule) beats the UA [hidden] rule, so the toggle in fact never hid. On
  // Home the collapsed 0-width middle column hides it anyway.
  const scopeRow = new Box()
    .flexRow()
    .items("stretch") // classic row had no align-items → buttons stretch
    .flexNone()
    .gap(1)
    .padX(4)
    .padT(4)
    .padB(0)
    .child(scopeBtn("Titles", "titles", false))
    .child(scopeBtn("Full text", "fulltext", true));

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
      new GhostButton(L)
        .growAuto()
        .minW(18)
        .padY(1)
        .padX(0)
        .size(13)
        .lineHeight(1.2)
        .noBorder()
        .bg("transparent")
        .color(fg(0.7))
        .cursor("pointer")
        .hover((s) => s.bg(fg(0.1)))
        .selected(
          computed(() => selectedLetter.get() === L),
          (s) => s.bg(accent(0.85)).color("rgb(var(--bg-window))"),
        )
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
  const vlist = virtualList(items, { estimateSize: 26 }, (entry) =>
    new ListRow({
      selected: computed(() => selectedId.get() === (entry.id ?? entry.word)),
      onClick: () => void openEntry(entry),
      borderBottom: true,
    })
      .h(26)
      .boxBorder()
      .lineHeight("17px")
      .ellipsis()
      .child(new Span().text(entry.label).ellipsis()),
  ).grow();
  const hint = new Box().p(10).color(fg(0.6)).italic().bindText(hintText).bindVisible(hintShown);
  vlist.child(hint);

  const listCol = new Box()
    .cls("omnia-list")
    .flexCol()
    .minH(0)
    // DELIBERATE divergence from the classic: clip the column so the A–Z
    // strip doesn't bleed over the Home splash when the middle column
    // collapses to 0 width (a long-standing classic-app glitch).
    .clip()
    // Bound (not static inline) so the classic `.is-home .omnia-list
    // { border-right: none }` collapse still applies on Home.
    .bindStyle(
      "border-right",
      computed(() => (modeSig.get() === "home" ? "none" : `1px solid ${fg(0.15)}`)),
    )
    .child(scopeRow)
    .child(letters)
    .child(vlist);

  // ── Reader pane ─────────────────────────────────────────────────────
  // content.ts owns the WebView + empty-placeholder pane; this view only
  // consumes it (mount + render calls) and hands reader-host.js the raw DOM
  // handle it needs for figure/nation-media hydration, the definition
  // popover, and dblclick word lookup.
  const content = createOmniaContent({
    onSection: (key: string) => void selectSection(key),
    onRandom: () => void openRandom(),
    onXref: (title: string) => void openXref(title),
  });
  let webviewEl: unknown = null;
  content.hostEl((el) => (webviewEl = el));
  const host = createReaderHost(webviewEl, {
    lookup: (word: string) => byKey.get("dictionary")!.lookup!(word),
    isCurrent: (token: number) => token === reqToken,
    activeKey: () => active.key,
    isHome: () => modeSig.get() === "home",
  });

  // Desktop: the rail is a resizable SplitView pane (persisted width); the
  // list|reader boundary stays a plain CSS grid (`.omnia-rest`) — it isn't a
  // SplitView, since the list column deliberately collapses to 0 width on
  // Home (a draggable divider there would fight that collapse). Mobile keeps
  // the original single 3-column/3-row grid (`.omnia-main`) unchanged — a
  // SplitView forces `display:flex` inline, which can't be overridden by a
  // grid-row-stacking override, so mobile never adopts SplitView at all.
  // `.omnia-list`'s border-right (dropped for both grids on Home) is ALREADY
  // reactive inline (`listCol`'s own `bindStyle` below), so it needs no grid-
  // level rule here — an inline style always beats a class-selector one.
  const isHome = computed(() => modeSig.get() === "home");
  let main: Box;
  if (MOBILE) {
    // On mobile the 3 panes always stack in a single column regardless of
    // Home/section — the classic sheet's `.omnia-main`/`.omnia-main.is-home`
    // desktop-column tracks (170px 240px 1fr / 170px 0 1fr) never actually
    // painted here: this branch only ever runs on mobile, where the mobile
    // override (was `:host([mobile]) .omnia-main`) unconditionally wins with
    // the SAME 1fr columns for both is-home states — so there's nothing left
    // to toggle.
    main = new Box()
      .grow()
      .minH(0)
      .gridCols("1fr")
      .gridRows("auto auto 1fr")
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
      .gridCols("240px 1fr")
      .bindStyle(
        "grid-template-columns",
        computed(() => (isHome.get() ? "0 1fr" : "240px 1fr")),
      )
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
    .bg("var(--bg-window)")
    .child(toolbar)
    .child(main)
    .child(statusbar);

  // ── List rendering ──────────────────────────────────────────────────

  async function renderList(): Promise<void> {
    const q = query.get().trim();
    scopeSel.set(searchMode.get());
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
        scopeSel.set("titles");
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
    content.loadEntry(title, html);
    host.hydrateEntry(token);
    recordView({ type: "entry", sectionKey: active.key, entry });
  }

  async function openXref(title: string): Promise<void> {
    await encyclopedia.ensureIndex();
    const entry = encyclopedia.resolveXref!(title);
    if (!entry) return;
    modeSig.set("section");
    active = encyclopedia;
    activeKeySig.set(active.key);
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
      activeKeySig.set(active.key);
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
      modeSig.set("home");
      selectedId.set(null);
      setQuery("");
      await renderHome();
      return;
    }
    modeSig.set("section");
    active = byKey.get(key) ?? SECTIONS[0];
    activeKeySig.set(active.key);
    selectedId.set(null);
    searchMode.set("titles");
    setQuery("");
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
    activeKeySig.set(active.key);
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
