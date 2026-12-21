// Omnia view (sdk/gui toolkit, DOM-free) — a multimedia reference library:
// a desktop-metaphor take on the 90s reference CD-ROM.
//
// Three-pane layout: a sections sidebar (Encyclopedia, Dictionary, …), a
// results list filtered by the search box, and a reading pane. Section
// logic (index/search/loadEntry over the disc volumes) lives in sections.ts
// (pure); the surrounding data model — Home/section/entry navigation
// history, the Article of the Day picker, list status/hint formatting, and
// the Home splash's links — lives in store.ts (also pure; see .claude/rules/
// gui-apps.md "Views are UI-only", issue #438 W4). The reading pane's
// content itself — the article MarkdownView and the toolkit-built Home
// splash — lives in content.ts; keyed media hydration and dictionary lookup
// live in reader-host.ts. This file keeps ONLY widget construction, signal
// wiring, and consuming what those modules expose (issue #438).

import {
  Box,
  StatusBar,
  Input,
  ToolbarItem,
  Segmented,
  Sidebar,
  SplitView,
  type SidebarGroup,
  fr,
  px,
  accentColor as accent,
  foregroundColor as fg,
  transparentColor as transparent,
  windowColor as bgWindow,
  Style,
  Text,
  Button,
  ListView,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import type { Widget, Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import {
  LETTERS,
  buildSections,
  corpusBase,
  corpusInstalled,
  type Entry,
  type Section,
} from "./sections.ts";
import { CancelError } from "../../sdk/system/packages/cancel.ts";
import { createReaderHost } from "./reader-host.ts";
import { createOmniaContent } from "./content.ts";
import {
  createOmniaHistory,
  homeSplashLinks,
  pickOfTheDay,
  sectionSupportsFullText,
  FULL_TEXT_UNAVAILABLE_HINT,
  searchingFullTextStatus,
  fullTextFallbackStatus,
  listStatus,
  listHint,
  type HistoryView,
} from "./store.ts";

export type OmniaView = MountedView<OmniaViewControls>;

interface OmniaViewControls {
  /** Post-show hook: install the corpus disc and refresh Home once mounted. */
  onShown(): void;
  /** Opens the first of `titles` the encyclopedia has, else searches it for
   *  the last (an `omnia:article` link, index.ts `openUrl`). */
  openTitles(titles: readonly string[]): Promise<void>;
}

function omniaView(cx: ViewCx): {
  root: Window;
  onShown(): void;
  openTitles(titles: readonly string[]): Promise<void>;
} {
  const SECTIONS = buildSections();
  const byKey = new Map(SECTIONS.map((s) => [s.key, s]));
  const encyclopediaSection = byKey.get("encyclopedia");
  if (!encyclopediaSection) throw new Error("Omnia has no encyclopedia section");
  const encyclopedia = encyclopediaSection;

  // The section the search box / results list act on. `mode` decides whether
  // the reader shows the Home landing or a section entry.
  let active: Section = encyclopedia;
  const modeSig = signal<"home" | "section">("home");
  const mobileReading = signal(false);
  const mobileHeaderTitle = signal("Section");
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
    if (MOBILE) mobileReading.set(false);
    void renderList();
  });

  // ── Sidebar ─────────────────────────────────────────────────────────
  // Mobile keeps the 3-pane grid (`.omnia-main`) stacked vertically, so its
  // rail still needs its own CSS border; desktop's rail is a SplitView pane
  // whose divider replaces that border (see the `main` assembly below).
  const MOBILE = isMobile();
  const groups: SidebarGroup[] = [
    { items: [{ id: "home", label: "Home" }] },
    { header: "Library", items: SECTIONS.map((s) => ({ id: s.key, label: s.label })) },
  ];
  const sidebar = new Sidebar(groups)
    .bindValue(railValue)
    .onChange((value) => {
      railValue.set(value);
    })
    .onChange((value) => void selectSection(value))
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
  const scopeRow = new Segmented<"titles" | "fulltext">(
    [
      { value: "titles" as const, label: "Titles" },
      { value: "fulltext" as const, label: "Full text" },
    ],
    { variant: "pill" },
  )
    .bindValue(searchMode)
    .onChange((value) => {
      searchMode.set(value);
    })
    .onChange(() => void renderList())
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
    .gap(MOBILE ? 3 : 1)
    .p(MOBILE ? 6 : 4)
    .borderBottom(fg(0.15));
  for (const L of LETTERS) {
    letters.child(
      new Button()
        .look("ghost")
        .text(L)
        .growAuto()
        .minW(MOBILE ? 30 : 18)
        .minH(MOBILE ? 30 : 0)
        .padY(MOBILE ? 4 : 1)
        .padX(MOBILE ? 4 : 0)
        .size(MOBILE ? 14 : 13)
        .lineHeight(1.2)
        .noBorder()
        .background(transparent())
        .foreground(fg(0.7))
        .cursor("pointer")
        .hover(new Style().background(fg(0.1)))
        .bindSelected(computed(() => selectedLetter.get() === L))
        .selectedSolid()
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
  const keyOf = (entry: Entry) => entry.id ?? entry.word ?? entry.label;
  const rowHeight = MOBILE ? 36 : 26;
  const vlist = new ListView<string>()
    .noBorder()
    .virtual({ estimateSize: rowHeight })
    .bindValue(computed(() => selectedId.get()))
    .onChange((key) => {
      const entry = items.get().find((candidate) => keyOf(candidate) === key);
      if (entry) void openEntry(entry);
    })
    .onRowNeeded(({ index, row }) => {
      row
        .rule()
        .h(rowHeight)
        .boxBorder()
        .lineHeight(px(rowHeight - 9))
        .ellipsis();
      row.child(new Text(items.get()[index]?.label ?? "").style("inline").ellipsis());
    })
    .bindRows(
      computed(() => items.get().map((entry) => ({ id: keyOf(entry), label: entry.label }))),
    )
    .bindEmpty(hintText)
    .grow();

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
  // content.ts owns the article MarkdownView, the Home splash and the
  // empty placeholder; this view only composes it and gives reader-host.ts
  // value-only resource and dictionary work.
  let host!: ReturnType<typeof createReaderHost>;
  const content = createOmniaContent({
    onSection: (key: string) => selectSection(key),
    onRandom: () => openRandom(),
    onXref: (title: string) => openXref(title),
    onInstallFigures: () => host.installFigures(reqToken),
  });
  host = createReaderHost(content, {
    lookup: (word: string) => {
      const dictionary = byKey.get("dictionary");
      if (!dictionary?.lookup)
        throw new TypeError("Omnia's dictionary section has no lookup capability");
      return dictionary.lookup(word);
    },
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
  let main: Widget;
  if (MOBILE) {
    // Mobile drill-down:
    //  • Home: compact horizontal section strip + Home splash (listCol hidden).
    //  • Section list: compact section strip + full-height listCol.
    //  • Article reader: `‹ Back` header + full-height content.pane.
    const showList = computed(() => modeSig.get() === "section" && !mobileReading.get());
    const showContent = computed(() => modeSig.get() === "home" || mobileReading.get());
    const showSectionStrip = computed(() => !mobileReading.get());

    const sectionItems: Array<{ id: string; label: string }> = [
      { id: "home", label: "Home" },
      ...SECTIONS.map((s) => ({ id: s.key, label: s.label })),
    ];
    const sectionStrip = new Box()
      .flexRow()
      .flexNone()
      .items("center")
      .gap(4)
      .padX(6)
      .padY(5)
      .scrollX()
      .borderBottom(fg(0.15))
      .bindVisible(showSectionStrip)
      .children(
        sectionItems.map((sec) =>
          new Button(sec.label)
            .look("ghost")
            .flexNone()
            .h(34)
            .padX(10)
            .rounded(4)
            .size(13)
            .border(fg(0.14))
            .bindBackground(computed(() => (railValue.get() === sec.id ? accent() : transparent())))
            .bindForeground(computed(() => (railValue.get() === sec.id ? bgWindow() : fg(0.85))))
            .onClick(() => {
              railValue.set(sec.id);
              void selectSection(sec.id);
            }),
        ),
      );

    const readerBackBar = new Box()
      .flexRow()
      .flexNone()
      .items("center")
      .gap(6)
      .padX(6)
      .padY(4)
      .borderBottom(fg(0.15))
      .bindVisible(mobileReading)
      .children([
        new Button("‹ Back")
          .look("ghost")
          .flexNone()
          .h(34)
          .padX(10)
          .size(13)
          .ariaLabel("Back to list")
          .onClick(() => {
            mobileReading.set(false);
          }),
        new Text()
          .grow()
          .minW(0)
          .size(13)
          .foreground(fg(0.7))
          .ellipsis()
          .bindText(mobileHeaderTitle),
      ]);

    listCol.grow().minW(0).minH(0).noBorder().bindVisible(showList);
    content.pane.grow().minW(0).minH(0).bindVisible(showContent);

    main = new Box()
      .flexCol()
      .grow()
      .minW(0)
      .minH(0)
      .child(sectionStrip)
      .child(readerBackBar)
      .child(listCol)
      .child(content.pane);
  } else {
    const restPane = new Box()
      .grow()
      .minW(0)
      .minH(0)
      .bindGridTracks(computed(() => (isHome.get() ? [px(0), fr(1)] : [px(240), fr(1)])))
      .child(listCol)
      .child(content.pane);
    // `slotPx` is the classic's 170px rail column, divider included.
    main = new SplitView(sidebar, restPane, {
      persistKey: "omnia.sidebar.w",
      slotPx: 170,
      min: 120,
      max: 320,
    });
  }

  const statusbar = new StatusBar().flexNone().child(new Text().bindText(status));

  const root = cx.window;
  root.fill().background(bgWindow()).child(main).child(statusbar);

  // ── List rendering ──────────────────────────────────────────────────

  async function renderList(): Promise<void> {
    const q = query.get().trim();
    selectedLetter.set(q ? null : activeLetter.get());
    const fullText = !!q && sectionSupportsFullText(active) && searchMode.get() === "fulltext";
    const token = ++listToken;

    let results: Entry[];
    if (fullText) {
      status.set(searchingFullTextStatus(q));
      if (!active.searchFull)
        throw new TypeError("The active Omnia section has no full-text search capability");
      const r = await active.searchFull(q);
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
    if (MOBILE) {
      mobileHeaderTitle.set(entry.label || active.label);
      mobileReading.set(true);
    }
    const token = ++reqToken;
    const { title, html } = await active.loadEntry(entry);
    if (token !== reqToken) return; // superseded
    const document = host.prepareEntry(title, html);
    content.loadEntry(document);
    host.hydrateEntry(token, document);
    recordView({ type: "entry", sectionKey: active.key, entry });
  }

  async function openXref(title: string): Promise<void> {
    await encyclopedia.ensureIndex();
    if (!encyclopedia.resolveXref)
      throw new TypeError("Omnia's encyclopedia has no cross-reference capability");
    const entry = encyclopedia.resolveXref(title);
    if (!entry) return;
    modeSig.set("section");
    active = encyclopedia;
    railValue.set(active.key);
    setQuery("");
    void renderList();
    void openEntry(entry);
  }

  async function openTitles(titles: readonly string[]): Promise<void> {
    await encyclopedia.ensureIndex();
    for (const t of titles) {
      const entry = encyclopedia.resolveXref?.(t) ?? null;
      if (entry) {
        await openXref(t);
        return;
      }
    }
    // None is an article: the encyclopedia's search, on the last (plainest) title.
    modeSig.set("section");
    active = encyclopedia;
    railValue.set(active.key);
    setQuery(titles.at(-1) ?? "");
    void renderList();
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
    switch (view.type) {
      case "home":
        await renderHome();
        break;
      case "section":
        await selectSection(view.key);
        break;
      case "entry":
        modeSig.set("section");
        active = byKey.get(view.sectionKey) ?? encyclopedia;
        railValue.set(active.key);
        setQuery("");
        await active.ensureIndex();
        void renderList();
        await openEntry(view.entry);
        break;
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
    if (MOBILE) mobileReading.set(false);
    if (key === "home") {
      selectedId.set(null);
      setQuery("");
      await renderHome();
      return;
    }
    modeSig.set("section");
    const section = byKey.get(key) ?? SECTIONS[0];
    if (!section) throw new Error("Omnia has no sections configured");
    active = section;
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
    if (MOBILE) mobileReading.set(false);
    railValue.set("home");
    ++reqToken;
    host.clearEntry();

    // Don't trigger the Setup wizard from the Contents splash — only surface
    // the Article of the Day if the disc is already installed.
    const idx = (await corpusInstalled()) ? await encyclopedia.ensureIndex() : [];
    const aotd = idx.length ? pickOfTheDay(idx) : null;

    content.loadHome(homeSplashLinks(idx.length, aotd));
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
    if (pick) void openEntry(pick);
  }

  // Back, Forward and Home are commands. The chords are mod+[ / mod+] / mod+shift+h, not
  // Alt+←/→/Home: Alt chords pass through text fields, and the search box
  // is an Input where Alt+←/→ move by word on macOS. Same choice as Help,
  // Surf and Filer. Home has no bare-Home chord: Home moves the caret.
  root.addCommand(
    new Command("omnia.back", "Back")
      .icon("chevron-left")
      .group("Navigate")
      .shortcut("mod+[")
      .bindEnabled(canBack)
      .onRun(() => void go(-1)),
  );
  root.addCommand(
    new Command("omnia.forward", "Forward")
      .icon("chevron-right")
      .group("Navigate")
      .shortcut("mod+]")
      .bindEnabled(canForward)
      .onRun(() => void go(1)),
  );
  root.addCommand(
    new Command("omnia.home", "Home")
      .icon("home")
      .group("Navigate")
      .shortcut("mod+shift+h")
      .onRun(() => {
        goHome();
      }),
  );
  root.titleCommands([]);
  root.addToolbarItem(
    new ToolbarItem("omnia.search", "Search").icon("search").content(searchInput),
  );
  root.toolbar(["omnia.back", "omnia.forward", "omnia.home", "omnia.search"], { id: "main" });

  // Escape dismisses an open reader popover. It needs the live "is a popover
  // open?" check a command's chord table can't express, so it stays a raw
  // window key handler (the chords above are commands).
  root.onKey((e) => {
    if (e.key === "Escape" && host.hasPopover()) {
      host.closePopover();
      e.consume();
    }
  });

  // Install the corpus disc on launch rather than deferring to the first
  // click. Once it's mounted, re-render Home so the Article of the Day
  // appears. A user cancel (CancelError) is expected — leave the splash as
  // the offline "Contents" view; a later action retries via corpusBase().
  function onShown(): void {
    corpusBase().then(
      () => {
        if (cx.window.isShowing() && modeSig.get() === "home") void renderHome();
      },
      (err: unknown) => {
        if (!(err instanceof CancelError)) console.error(err);
      },
    );
  }

  void renderHome();

  return { root, onShown, openTitles };
}

export function buildOmniaView(window: Window): OmniaView {
  return mountView(window, omniaView);
}
