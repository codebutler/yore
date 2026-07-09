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
// content DOM — article innerHTML, figure hydration, click/dblclick
// delegation, the definition popover — lives in reader-host.js (the DOM
// boundary). The article/splash/popover styling is content-driven (rendered
// corpus HTML), so it rides a rootCss micro-sheet rather than fluent methods.

import {
  Window,
  Box,
  Label,
  Icon,
  Input,
  StatusBar,
  Toolbar,
  ToolButton,
  GhostButton,
  Article,
  EmptyState,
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
import {
  createOmniaHistory,
  pickOfTheDay,
  sectionSupportsFullText,
  FULL_TEXT_UNAVAILABLE_HINT,
  searchingFullTextStatus,
  fullTextFallbackStatus,
  listStatus,
  listHint,
  homeSplashHtml,
  type HistoryView,
} from "./store.ts";

// Content-driven styling the fluent methods can't express: the main grid's
// is-home / mobile states, :disabled nav buttons, and everything inside the
// rendered article HTML (corpus markup, splash, figures, popover) — a
// straight carry of the classic sheet's content rules. `.omnia-main` (a true
// CSS grid) is only used on mobile, where the 3 panes stack vertically — see
// the mobile branch below. On desktop the rail is a resizable SplitView pane
// (flex, not grid), so the list|reader pair gets its own grid, `.omnia-rest`.
const OMNIA_CSS = `
.omnia-main {
  display: grid;
  grid-template-columns: 170px 240px 1fr;
  min-height: 0;
}
.omnia-main.is-home {
  grid-template-columns: 170px 0 1fr;
}
.omnia-main.is-home .omnia-list {
  border-right: none;
}
.omnia-rest {
  display: grid;
  grid-template-columns: 240px 1fr;
  min-height: 0;
}
.omnia-rest.is-home {
  grid-template-columns: 0 1fr;
}
.omnia-rest.is-home .omnia-list {
  border-right: none;
}
.omnia-navbtn:disabled {
  opacity: 0.4;
  cursor: var(--cursor-not-allowed);
}
.omnia-article,
.omnia-article * {
  -webkit-user-select: text;
  user-select: text;
}
.omnia-article h1 {
  font-size: 22px;
  margin: 0 0 10px;
  border-bottom: 1px solid rgb(var(--c-fg) / 0.2);
  padding-bottom: 6px;
}
.omnia-article p {
  margin: 0 0 10px;
  line-height: 1.5;
  max-width: 62ch;
}
.omnia-article a[data-xref] {
  color: rgb(var(--c-accent) / 1);
  cursor: var(--cursor-pointer);
  text-decoration: underline;
  text-decoration-style: dotted;
}
.omnia-fig {
  margin: 0 0 14px;
  max-width: 62ch;
  text-align: center;
}
.omnia-fig img {
  max-width: 100%;
  height: auto;
  border: 1px solid rgb(var(--c-fg) / 0.25);
  background: rgb(var(--c-fg) / 0.04);
}
.omnia-fig figcaption {
  margin-top: 4px;
  font-size: 13px;
  font-style: italic;
  color: rgb(var(--c-fg) / 0.7);
  text-align: center;
}
.omnia-fig-missing img {
  display: none;
}
.omnia-fig-note {
  margin-top: 4px;
  font-size: 12px;
  font-style: italic;
  color: rgb(var(--c-fg) / 0.5);
}
.omnia-fig-cta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0 0 14px;
  padding: 8px 10px;
  max-width: 62ch;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: rgb(var(--c-accent) / 0.08);
}
.omnia-fig-cta span {
  color: rgb(var(--c-fg) / 0.8);
}
.omnia-nation-media {
  float: right;
  width: 200px;
  margin: 0 0 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnia-nation-media img {
  width: 100%;
  height: auto;
  border: 1px solid rgb(var(--c-fg) / 0.25);
  background: rgb(var(--c-fg) / 0.04);
}
.omnia-nation-media .omnia-flag {
  max-height: 134px;
  object-fit: contain;
}
.omnia-defn {
  margin: 0 0 12px;
  line-height: 1.5;
  max-width: 62ch;
}
.omnia-quote {
  margin: 0 0 8px;
  line-height: 1.5;
  max-width: 62ch;
  font-size: 17px;
}
.omnia-source {
  margin: 0;
  color: rgb(var(--c-fg) / 0.65);
  font-style: italic;
  max-width: 62ch;
}
.omnia-ingredients {
  margin: 0 0 14px;
  padding: 10px 14px 10px 30px;
  max-width: 62ch;
  list-style: square;
  background: rgb(var(--c-accent) / 0.07);
  border-left: 3px solid rgb(var(--c-accent) / 0.5);
}
.omnia-ingredients li {
  margin: 2px 0;
  line-height: 1.4;
}
.omnia-chronicle-head {
  margin: 16px 0 4px;
}
.omnia-splash {
  position: relative;
  height: 100%;
  padding: 40px 44px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.omnia-splash-art {
  position: absolute;
  right: -40px;
  bottom: -30px;
  width: min(58%, 420px);
  height: auto;
  color: rgb(var(--c-fg) / 1);
  opacity: 0.1;
  pointer-events: none;
}
.omnia-splash-head {
  position: relative;
  z-index: 1;
  margin-bottom: 34px;
}
.omnia-wordmark {
  font-family: Georgia, "Times New Roman", serif;
  font-size: 64px;
  font-weight: 400;
  line-height: 1;
  letter-spacing: 4px;
  color: rgb(var(--c-fg) / 0.92);
}
.omnia-edition {
  font-size: 64px;
  letter-spacing: 0;
  margin-left: 10px;
  color: rgb(var(--c-accent) / 1);
}
.omnia-subtitle {
  font-family: Georgia, "Times New Roman", serif;
  font-style: italic;
  font-size: 26px;
  letter-spacing: 6px;
  color: rgb(var(--c-fg) / 0.6);
  margin-top: 2px;
}
.omnia-contents {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 60ch;
}
.omnia-link {
  display: block;
  padding-left: 12px;
  border-left: 3px solid rgb(var(--c-fg) / 0.35);
  cursor: var(--cursor-pointer);
  text-decoration: none;
  color: inherit;
}
.omnia-link:hover {
  border-left-color: rgb(var(--c-accent) / 1);
}
.omnia-link strong {
  display: block;
  font-size: 19px;
  font-weight: 700;
  color: rgb(var(--c-fg) / 0.92);
}
.omnia-link:hover strong {
  color: rgb(var(--c-accent) / 1);
}
.omnia-link em {
  font-style: italic;
  font-size: 15px;
  color: rgb(var(--c-fg) / 0.65);
}
:host([mobile]) .omnia-main.is-home {
  grid-template-columns: 1fr;
}
:host([mobile]) .omnia-wordmark,
:host([mobile]) .omnia-edition {
  font-size: 44px;
}
.omnia-defn-pop {
  position: fixed;
  z-index: 50;
  max-height: 260px;
  overflow-y: auto;
  padding: 10px 12px;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.4);
  box-shadow: 2px 2px 0 rgb(var(--c-fg) / 0.25);
}
.omnia-defn-pop-word {
  font-weight: 700;
  font-size: 16px;
  margin-bottom: 4px;
  color: rgb(var(--c-accent) / 1);
}
.omnia-defn-pop .omnia-defn {
  margin: 0;
  font-size: 14px;
}
:host([mobile]) .omnia-main {
  grid-template-columns: 1fr;
  grid-template-rows: auto auto 1fr;
}`;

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
      host.showEmpty();
    }
    void renderList();
  });

  // ── Nav buttons ─────────────────────────────────────────────────────
  // ToolButton self-classes `.cb-toolbar-btn` (the same shared face plain
  // `cb-toolbar > button` children get). `.omnia-navbtn:disabled`'s
  // not-allowed cursor targets a REAL `:disabled` pseudo-class, which never
  // matches a custom element — a bindStyle reproduces it explicitly instead
  // (empty string clears the inline override, restoring the CSS pointer).
  const navBtn = (icon: string, tip: string) =>
    new ToolButton()
      .cls("omnia-navbtn")
      .minW(28)
      .h(24)
      .inlineFlex()
      .justify("center")
      .tooltip(tip)
      .child(new Icon(icon));
  const backBtn = navBtn("chevron-left", "Back (Alt+←)")
    .bindAttr(
      "disabled",
      computed(() => (canBack.get() ? null : "")),
    )
    .bindStyle(
      "cursor",
      computed(() => (canBack.get() ? "" : "var(--cursor-not-allowed)")),
    )
    .onClick(() => void go(-1));
  const fwdBtn = navBtn("chevron-right", "Forward (Alt+→)")
    .bindAttr(
      "disabled",
      computed(() => (canForward.get() ? null : "")),
    )
    .bindStyle(
      "cursor",
      computed(() => (canForward.get() ? "" : "var(--cursor-not-allowed)")),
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

  const vlist = virtualList(items, { estimateSize: 26 }, (entry) =>
    new Box()
      .text(entry.label)
      .h(26)
      .boxBorder()
      .lineHeight("17px")
      .padY(4)
      .padX(10)
      .cursor("pointer")
      .ellipsis()
      .borderBottom(fg(0.06))
      .hover((s) => s.bg(fg(0.06)))
      .selected(
        computed(() => selectedId.get() === (entry.id ?? entry.word)),
        (s) => s.bg(accent(0.25)),
      )
      .onClick(() => void openEntry(entry)),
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
  // osStyle() (no overlay) matches the real OS <cb-empty>'s plain/inline look
  // pixel-for-pixel AND — unlike the default EmptyState recipe, which sets an
  // inline flex display — leaves `display` alone, so reader-host.js's plain
  // `empty.hidden = …` toggle (no signal involved) keeps working.
  const empty = new EmptyState().osStyle().text("Select an entry to read.");
  const article = new Article().cls("omnia-article").attr("hidden", "");
  const reader = new Box().relative().scrollY().padY(18).padX(24).child(empty).child(article);

  // Desktop: the rail is a resizable SplitView pane (persisted width); the
  // list|reader boundary stays a plain CSS grid (`.omnia-rest`) — it isn't a
  // SplitView, since the list column deliberately collapses to 0 width on
  // Home (a draggable divider there would fight that collapse). Mobile keeps
  // the original single 3-column/3-row grid (`.omnia-main`) unchanged — a
  // SplitView forces `display:flex` inline, which can't be overridden by the
  // `:host([mobile])` grid-row-stacking rules below, so mobile never adopts
  // SplitView at all.
  const isHome = computed(() => modeSig.get() === "home");
  let main: Box;
  if (MOBILE) {
    main = new Box()
      .cls("omnia-main")
      .grow()
      .rootCss(OMNIA_CSS)
      .bindClass("is-home", isHome)
      .child(sidebar)
      .child(listCol)
      .child(reader);
  } else {
    // 169 (not 170) + the SplitView's 1px divider = the classic's 170px rail
    // column, so the list|reader boundary lands at the same x as before —
    // the divider replaces the rail's border-right, not adds to it.
    const railPane = sidebar.flexNone().w(169).minW(0);
    const restPane = new Box()
      .cls("omnia-rest")
      .grow()
      .minW(0)
      .minH(0)
      .bindClass("is-home", isHome)
      .child(listCol)
      .child(reader);
    main = new SplitView(railPane, restPane, {
      persistKey: "omnia.sidebar.w",
      min: 120,
      max: 320,
    })
      .grow()
      .minH(0)
      .rootCss(OMNIA_CSS);
  }

  const statusbar = new StatusBar().flexNone().child(new Label().bindText(status));

  const root = new Window(cx.chrome)
    .fill()
    .bg("var(--bg-window)")
    .child(toolbar)
    .child(main)
    .child(statusbar);

  // The reader host owns the content DOM (innerHTML, hydration, delegation).
  let readerEl: unknown = null;
  let articleEl: unknown = null;
  let emptyEl: unknown = null;
  reader.hostEl((el) => (readerEl = el));
  article.hostEl((el) => (articleEl = el));
  empty.hostEl((el) => (emptyEl = el));
  const host = createReaderHost(readerEl, articleEl, emptyEl, {
    onSection: (key: string) => void selectSection(key),
    onRandom: () => void openRandom(),
    onXref: (title: string) => void openXref(title),
    lookup: (word: string) => byKey.get("dictionary")!.lookup!(word),
    isCurrent: (token: number) => token === reqToken,
    activeKey: () => active.key,
    isHome: () => modeSig.get() === "home",
  });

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
    host.renderEntry(title, html, token);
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
    host.showEmpty();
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

    host.renderHome(homeSplashHtml(idx.length, aotd));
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

  // Keyboard navigation. Alt+←/→ walk history; Alt+Home returns to
  // Contents; Escape dismisses the definition popover.
  cx.chrome.onKey((e) => {
    if (e.key === "Escape" && host.hasPopover()) {
      host.closePopover();
      return true;
    }
    if (!e.alt || e.ctrl || e.meta) return false;
    if (e.key === "ArrowLeft") {
      void go(-1);
      return true;
    }
    if (e.key === "ArrowRight") {
      void go(1);
      return true;
    }
    if (e.key === "Home") {
      goHome();
      return true;
    }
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
