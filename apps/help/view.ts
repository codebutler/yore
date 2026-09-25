// Help view (sdk/gui toolkit, DOM-free) — the documentation/help center,
// styled after the classic MSDN Library: a Back/Forward/Home toolbar with a
// breadcrumb locator, a tabbed left pane (Contents tree, a keyword Index
// with a filter field, and full-text Search), and an article pane.
//
// Three kinds of content, one window:
//   Applications — one page per app that declares a `help` manifest field.
//   Developer    — the project's reference docs (README + docs/*.md), plus
//                  the Application Index and Scripting Reference generated
//                  from the registry (content.js).
//   Wren         — the Wren language guide, the core and desktop library
//                  references and any app's object model (Wrench), built by
//                  wren-store.ts from source + authored docs/wren/ pages.
//   System APIs  — every shared module in the js/ tree, grouped by directory
//                  from the committed sdk-index.json (regenerated on main); each page is generated
//                  from the module's own source at view time (api-doc.js).
//
// The data model — the SDK index loader, the Contents outline build, markdown
// page resolution, and the back/forward navigation history — lives in
// store.ts (pure, headless-importable); this file is UI only: widget
// construction, signal wiring, and the render calls that consume store
// results — see .claude/rules/gui-apps.md "Views are UI-only" (issue #438 W4).
//
// The article pane is a retained HtmlDocument inside an ordinary scrollY()
// Box, not a browsing context — Help renders trusted in-app content (repo docs
// + registry-generated pages, no scripts). The renderer owns the nested
// content boundary and opaque markdown recipe; links return as href values.

import {
  Box,
  Label,
  Icon,
  TabbedPane,
  HtmlDocument,
  Toolbar,
  NavGroup,
  Tree,
  Span,
  SplitView,
  ListRow,
  SearchField,
  VirtualList,
  each,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed, effect } from "../../../sdk/std/signal.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { APPS as APPS_RAW, loadAppModule } from "../../../sdk/system/apps.ts";
import { mdToHtml } from "../../../sdk/lib/markdown.ts";
import { linkifyInlineCode } from "./api-doc.ts";
import {
  TITLE,
  ICON_PAGE,
  createHelpIndex,
  loadMarkdown,
  buildOutline,
  outlineToTreeNodes,
  ancestors,
  breadcrumb,
  createHelpHistory,
  createHelpSearch,
  buildIndexEntries,
  filterIndexEntries,
  fetchText,
  type AppsMap,
  type Outline,
} from "./store.ts";
import { createWrenCatalog, type IndexEntry } from "./wren-store.ts";

// The registry's inferred literal type has no string index — the help pages
// look apps up dynamically by id.
const APPS = APPS_RAW as AppsMap;

export interface HelpView {
  /** Deep-link into a topic (null → welcome, or keep the current page). */
  navigate(value: string | null): Promise<void>;
  /** Open the page for Wren class `name` (the Wren overview when none covers
   *  it); see WrenCatalog.classTopic. */
  navigateToClass(name: string, objectModel?: string): Promise<void>;
  dispose(): void;
}

function helpView(cx: ViewCx): Omit<HelpView, "dispose"> & { root: Window } {
  const helpIndex = createHelpIndex();
  const helpHistory = createHelpHistory();
  const wren = createWrenCatalog(APPS_RAW, fetchText);

  let outline: Outline = { nodes: [], labelOf: new Map(), parentOf: new Map(), leaves: [] };

  const expanded = new Set<string>(["grp:apps", "grp:wren", "grp:dev", "grp:sysapi"]);

  const currentSig = signal<string | null>(null); // mirrors helpHistory.current() for bindings
  const canBack = signal(false);
  const canForward = signal(false);
  const locatorText = signal("");
  const pane = signal("contents");
  const indexEntries = signal<readonly IndexEntry[]>([]);
  const indexQuery = signal("");
  const searchQuery = signal("");
  const searchResults = signal<readonly { value: string; label: string }[]>([]);
  const searchStatus = signal("Type a word or two to search every page.");
  const search = createHelpSearch(
    () => outline,
    (value) => loadMarkdown(value, APPS, helpIndex, wren),
  );

  const tree = new Tree()
    .padY(4)
    .color(fg(0.9))
    .onSelect((id, kind) => {
      if (kind === "leaf") select(id);
    })
    .onToggle((id, isExpanded) => {
      if (isExpanded) expanded.add(id);
      else expanded.delete(id);
      // A toggle keeps the tree's own selection: from the keyboard it is the
      // branch just opened or closed, and snapping it back to the open
      // article would lose the user's place mid-walk.
      renderTree(false);
    });

  function renderTree(showCurrent = true): void {
    tree.nodes(outlineToTreeNodes(outline.nodes, expanded)).expanded(expanded);
    const cur = helpHistory.current();
    if (showCurrent && cur != null) tree.value(cur);
  }

  // help:// links inside the rendered page route back into the tree; http(s)
  // links open in the browser. HtmlDocument.onLink hands back href values and
  // always consumes the click so in-process content never navigates the shell.
  const article = new HtmlDocument("markdown").onLink((href) => {
    if (href.startsWith("help://")) {
      select(href.slice("help://".length));
    } else if (/^https?:\/\//.test(href)) {
      void loadAppModule("surf").then((m) => m?.openUrl?.(href) ?? m?.show?.());
    }
  });
  const articlePane = new Box().grow().minW(0).minH(0).scrollY().bg(bgWindow()).child(article);

  async function renderContent(value: string): Promise<void> {
    let md: string;
    try {
      md = await loadMarkdown(value, APPS, helpIndex, wren);
    } catch (err) {
      md = `# Couldn't load this page\n\n\`\`\`\n${String(err)}\n\`\`\``;
    }
    // Stale-guard: a faster click may have moved on while we awaited.
    if (helpHistory.current() !== value) return;
    // Wren pages cross-link class names within the section; everything else
    // links JS module exports to their System API pages.
    const links = value.startsWith("wren") ? wren.linkMap() : helpIndex.linkMap();
    const html = mdToHtml(linkifyInlineCode(md, links));
    article.loadHtml(`<div class="md-doc">${html}</div>`);
    articlePane.scrollTo(0, 0);
  }

  // Reflect the active topic in the tree, the Index list, the window title,
  // and the locator.
  function syncSelection(value: string): void {
    for (const id of ancestors(outline.parentOf, value)) expanded.add(id);
    renderTree();
    currentSig.set(value);
    const label = outline.labelOf.get(value);
    cx.window.title(label && value !== "welcome" ? `Help — ${label}` : TITLE);
    locatorText.set(breadcrumb(outline.labelOf, outline.parentOf, value));
  }

  // Central navigation. `push` records history (off for back/forward replay).
  function select(value: string, push = true): void {
    if (!helpHistory.push(value, push)) return;
    syncSelection(value);
    updateNav();
    void renderContent(value);
  }

  function updateNav(): void {
    canBack.set(helpHistory.canBack());
    canForward.set(helpHistory.canForward());
  }

  cx.action("back", () => {
    const next = helpHistory.goBack();
    if (next == null) return;
    syncSelection(next);
    updateNav();
    void renderContent(next);
  });
  cx.action("forward", () => {
    const next = helpHistory.goForward();
    if (next == null) return;
    syncSelection(next);
    updateNav();
    void renderContent(next);
  });
  cx.action("home", () => select("welcome"));

  // ── Toolbar ─────────────────────────────────────────────────────────
  // ToolButton (<yore-tool-button>) self-classes `.yore-toolbar-btn` on connect —
  // the shared base-sheet rule already supplies the hover/press wash AND the
  // [disabled] opacity/cursor/pointer-events treatment, so no inline style
  // overrides are needed here.
  const navGroup = new NavGroup({
    gap: 2,
    back: { tooltip: "Back", enabled: canBack, onClick: () => cx.dispatch("back") },
    forward: { tooltip: "Forward", enabled: canForward, onClick: () => cx.dispatch("forward") },
    home: { tooltip: "Home", onClick: () => cx.dispatch("home") },
  });
  const toolbar = new Toolbar()
    .gap(2)
    .child(navGroup)
    .child(
      new Label().mL(10).size(13).color(fg(0.7)).clip().nowrap().ellipsis().bindText(locatorText),
    );

  // ── Left pane: Contents tree + Index + Search ──────────────────────
  const indexRows = computed(() => filterIndexEntries(indexEntries.get(), indexQuery.get()));
  const indexList = new VirtualList(
    indexRows,
    { estimateSize: 26, key: (entry) => `${entry.label}\u0000${entry.value}` },
    (entry) =>
      new ListRow({
        selected: computed(() => currentSig.get() === entry.get().value),
        onClick: () => select(entry.get().value),
      })
        .h(26)
        .boxBorder()
        .padY(0)
        .nowrap()
        .child(new Span().bindText(computed(() => entry.get().label)).ellipsis()),
  )
    .grow()
    .minH(0)
    .thinScrollbar();
  const indexPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(
      new SearchField(indexQuery, { placeholder: "Type a keyword" })
        .flexNone()
        .borderBottom(accent(0.15)),
    )
    .child(indexList);

  // Full text: debounced, and stale-guarded so a slow first build (it loads
  // every page once) never overwrites a newer query's results.
  let searchSeq = 0;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    const q = searchQuery.get().trim();
    if (searchTimer) clearTimeout(searchTimer);
    if (!q) {
      // A search already in flight — the slow first index build — must not
      // publish results after the field is cleared. Bumping the sequence
      // makes its stale check fail.
      searchSeq++;
      searchResults.set([]);
      searchStatus.set("Type a word or two to search every page.");
      return;
    }
    const seq = ++searchSeq;
    searchTimer = setTimeout(() => {
      searchStatus.set("Searching…");
      void search.search(q).then((hits) => {
        if (seq !== searchSeq) return;
        searchResults.set(hits);
        searchStatus.set(
          hits.length ? `${hits.length} page${hits.length === 1 ? "" : "s"}` : "No pages match.",
        );
      });
    }, 250);
  });
  const searchPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(
      new SearchField(searchQuery, { placeholder: "Search all pages" })
        .flexNone()
        .borderBottom(accent(0.15)),
    )
    .child(new Label().padX(10).padY(4).size(13).color(fg(0.6)).bindText(searchStatus))
    .child(
      each(
        searchResults,
        (hit) =>
          new ListRow({
            leading: new Icon(ICON_PAGE.replace(/^px-/, "")).w(14).h(14).opacity(0.7),
            selected: computed(() => currentSig.get() === hit.value),
            onClick: () => select(hit.value),
          })
            .nowrap()
            .child(new Span().text(hit.label).ellipsis()),
        new Box().flexCol().grow().minH(0).scrollY().thinScrollbar(),
      ),
    );

  const paneTabs = new TabbedPane(
    [
      { value: "contents", label: "Contents" },
      { value: "index", label: "Index" },
      { value: "search", label: "Search" },
    ],
    pane,
  )
    .flexNone()
    .pane("contents", new Box().grow().minH(0).scrollY().thinScrollbar().child(tree))
    .pane("index", indexPane)
    .pane("search", searchPane);

  const leftPane = new Box()
    .flexCol()
    .minH(0)
    .p(6)
    .bg(accent(0.04))
    .child(paneTabs)
    .child(paneTabs.panes);

  // ── Assembly ────────────────────────────────────────────────────────
  // `slotPx` is the classic leftPane's declared 210px border-box width, whose
  // now-removed 1px borderRight the divider replaces.
  const split = new SplitView(leftPane, articlePane, {
    persistKey: "help.sidebar.w",
    slotPx: 210,
    min: 150,
    max: 420,
  });

  cx.window.fill().minH(0);
  const root = cx.window.child(toolbar.flexNone()).child(split);

  async function navigate(value: string | null): Promise<void> {
    await Promise.all([helpIndex.ensureLoaded(), wren.ensureLoaded()]);
    outline = buildOutline(APPS, helpIndex, wren);
    indexEntries.set(buildIndexEntries(outline, wren.indexEntries()));
    renderTree();
    select(value || helpHistory.current() || "welcome");
  }

  async function navigateToClass(name: string, objectModel?: string): Promise<void> {
    await wren.ensureLoaded();
    await navigate(wren.classTopic(name, objectModel) ?? "wren");
  }

  return { root, navigate, navigateToClass };
}

export function buildHelpView(window: Window): HelpView {
  const { navigate, navigateToClass, dispose } = mountView(window, helpView);
  return { navigate, navigateToClass, dispose };
}
