// Help view (sdk/gui toolkit, DOM-free) — the documentation/help center,
// styled after the classic MSDN Library: a Back/Forward/Home toolbar with a
// breadcrumb locator, a tabbed left pane (Contents tree + alphabetical
// Index), and an article iframe.
//
// Three kinds of content, one window:
//   Applications — one page per app that declares a `help` manifest field.
//   Developer    — the project's reference docs (README + docs/*.md), plus
//                  the Application Index and Scripting Reference generated
//                  from the registry (content.js).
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
  bindWidget,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed } from "../../../sdk/gui/reactive.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { APPS as APPS_RAW, loadAppModule } from "../../app-registry.ts";
import { mdToHtml } from "../../markdown.ts";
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
  type AppsMap,
  type Outline,
} from "./store.ts";

// The registry's inferred literal type has no string index — the help pages
// look apps up dynamically by id.
const APPS = APPS_RAW as AppsMap;

export interface HelpView {
  /** Deep-link into a topic (null → welcome, or keep the current page). */
  navigate(value: string | null): Promise<void>;
  dispose(): void;
}

function helpView(cx: ViewCx): { root: Window; navigate(value: string | null): Promise<void> } {
  const helpIndex = createHelpIndex();
  const helpHistory = createHelpHistory();

  let outline: Outline = { nodes: [], labelOf: new Map(), parentOf: new Map(), leaves: [] };

  const expanded = new Set<string>(["grp:apps", "grp:dev", "grp:sysapi"]);

  const currentSig = signal<string | null>(null); // mirrors helpHistory.current() for bindings
  const canBack = signal(false);
  const canForward = signal(false);
  const locatorText = signal("");
  const pane = signal("contents");
  const outlineTick = signal(0);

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
      md = await loadMarkdown(value, APPS, helpIndex);
    } catch (err) {
      md = `# Couldn't load this page\n\n\`\`\`\n${String(err)}\n\`\`\``;
    }
    // Stale-guard: a faster click may have moved on while we awaited.
    if (helpHistory.current() !== value) return;
    const html = mdToHtml(linkifyInlineCode(md, helpIndex.linkMap()));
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

  // ── Left pane: Contents tree + Index list ───────────────────────────
  const indexList = bindWidget(() => {
    outlineTick.get();
    const col = new Box().flexCol().padY(4);
    for (const leaf of [...outline.leaves].sort((a, b) => a.label.localeCompare(b.label))) {
      const row = new ListRow({
        leading: new Icon((leaf.leafIcon || ICON_PAGE).replace(/^px-/, ""))
          .w(14)
          .h(14)
          .opacity(0.7),
        selected: computed(() => currentSig.get() === leaf.id),
        onClick: () => select(leaf.id),
      })
        .nowrap()
        .child(new Span().text(leaf.label));
      col.child(row);
    }
    return col;
  });
  // Inline display, not the hidden attribute: yore-tree's self-adopted :host
  // rule out-specifies the UA [hidden] rule (the classic style.css carried an
  // explicit `[hidden] { display: none }` override for the same reason).
  const paneTabs = new TabbedPane(
    [
      { value: "contents", label: "Contents" },
      { value: "index", label: "Index" },
    ],
    pane,
  )
    .flexNone()
    .pane("contents", tree)
    .pane("index", indexList);

  // 209, not 210: the classic leftPane's declared 210px border-box WIDTH
  // included its now-removed 1px borderRight, so the visible content area
  // was really 209px. SplitView's divider is a separate 1px sibling (not a
  // border baked into pane A's box), so pane A's own width must drop by
  // that 1px to keep the total sidebar-column width — and therefore the
  // article pane's width — pixel-identical to the classic layout.
  const leftPane = new Box()
    .flexNone()
    .w(209)
    .flexCol()
    .minH(0)
    .bg(accent(0.04))
    .child(paneTabs)
    // The sidebar (Contents tree / Index list) uses the smaller 10px custom
    // scrollbar; the wider default 16px would crowd the narrow 209px rail.
    .child(new Box().grow().scrollY().thinScrollbar().child(tree).child(indexList));

  // ── Assembly ────────────────────────────────────────────────────────
  const split = new SplitView(leftPane, articlePane, {
    persistKey: "help.sidebar.w",
    min: 150,
    max: 420,
  })
    .grow()
    .minH(0);

  cx.window.fill().minH(0);
  const root = cx.window.child(toolbar.flexNone()).child(split);

  async function navigate(value: string | null): Promise<void> {
    await helpIndex.ensureLoaded();
    outline = buildOutline(APPS, helpIndex);
    outlineTick.set(outlineTick.get() + 1);
    renderTree();
    select(value || helpHistory.current() || "welcome");
  }

  return { root, navigate };
}

export function buildHelpView(window: Window): HelpView {
  const { navigate, dispose } = mountView(window, helpView);
  return { navigate, dispose };
}
