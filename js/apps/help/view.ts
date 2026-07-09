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
//                  from the committed sdk-index.json; each page is generated
//                  from the module's own source at view time (api-doc.js).
//
// The data model — the SDK index loader, the Contents outline build, markdown
// page resolution, and the back/forward navigation history — lives in
// store.ts (pure, headless-importable); this file is UI only: widget
// construction, signal wiring, and the render calls that consume store
// results — see .claude/rules/gui-apps.md "Views are UI-only" (issue #438 W4).

import {
  Window,
  Box,
  Label,
  Icon,
  TabbedPane,
  ContentFrame,
  Toolbar,
  Tree,
  Span,
  Button,
  SplitView,
  signal,
  computed,
  effect,
  bindWidget,
  accent,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { APPS as APPS_RAW, loadAppModule } from "../../app-registry.js";
import { mdToHtml, wrapMarkdownHtml } from "../../markdown.js";
import { linkifyInlineCode } from "./api-doc.js";
import { wireFrameLinks } from "./frame-links.js";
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
    .onSelect((id, kind) => {
      if (kind === "leaf") select(id);
    })
    .onToggle((id, isExpanded) => {
      if (isExpanded) expanded.add(id);
      else expanded.delete(id);
      renderTree();
    });

  function renderTree(): void {
    tree.nodes(outlineToTreeNodes(outline.nodes, expanded)).expanded(expanded);
    const cur = helpHistory.current();
    if (cur != null) tree.value(cur);
  }

  const frame = new ContentFrame()
    .sandbox("allow-same-origin")
    .attr("title", "Help content")
    .grow()
    .wFull()
    .h("100%")
    .borderNone()
    .bg("var(--bg-window, #f2f6fa)");
  let frameEl: unknown = null;
  frame.hostEl((el) => (frameEl = el));
  // help:// links inside the rendered page route back into the tree; http(s)
  // links open in the browser (frame-links.js owns the contentDocument side).
  wireFrameLinks(frameEl as never, {
    onHelpLink: (value: string) => select(value),
    onExternalLink: (href: string) => {
      void loadAppModule("surf").then((m) => m?.openUrl?.(href) ?? m?.show?.());
    },
  });

  async function renderContent(value: string): Promise<void> {
    let md: string;
    try {
      md = await loadMarkdown(value, APPS, helpIndex);
    } catch (err) {
      md = `# Couldn't load this page\n\n\`\`\`\n${String(err)}\n\`\`\``;
    }
    // Stale-guard: a faster click may have moved on while we awaited.
    if (helpHistory.current() !== value) return;
    frame.srcdoc(wrapMarkdownHtml(mdToHtml(linkifyInlineCode(md, helpIndex.linkMap()))));
  }

  // Reflect the active topic in the tree, the Index list, the window title,
  // and the locator.
  function syncSelection(value: string): void {
    for (const id of ancestors(outline.parentOf, value)) expanded.add(id);
    renderTree();
    currentSig.set(value);
    const label = outline.labelOf.get(value);
    cx.chrome.setTitle(label && value !== "welcome" ? `Help — ${label}` : TITLE);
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
  // Plain buttons in cb-toolbar (base face + CSS hover); the [disabled]
  // opacity/cursor treatment was app CSS — expressed reactively here.
  const navBtn = (icon: string, tip: string, action: string, enabled: () => boolean) => {
    // Button's defaults (72px min-width, 12px padX, .1/.18 hover/active wash)
    // are the dialog-chrome face, not the cb-toolbar face — reset to the
    // cb-toolbar > button values (base.css) this control actually painted.
    const b = new Button()
      .minW(0)
      .padX(10)
      .hover((s) => s.bg(accent(0.12)))
      .active((s) => s.bg(accent(0.2)))
      .tooltip(tip)
      .child(new Icon(icon))
      .bindAttr(
        "disabled",
        computed(() => (enabled() ? null : "")),
      )
      .onClick(() => cx.dispatch(action));
    b.own(effect(() => void b.opacity(enabled() ? 1 : 0.4)));
    b.own(effect(() => void b.cursor(enabled() ? "pointer" : "not-allowed")));
    return b;
  };
  const toolbar = new Toolbar()
    .gap(2)
    .child(navBtn("arrow-left", "Back", "back", () => canBack.get()))
    .child(navBtn("arrow-right", "Forward", "forward", () => canForward.get()))
    .child(navBtn("home", "Home", "home", () => true))
    .child(
      new Label().mL(10).size(13).color(fg(0.7)).clip().nowrap().ellipsis().bindText(locatorText),
    );

  // ── Left pane: Contents tree + Index list ───────────────────────────
  const indexList = bindWidget(() => {
    outlineTick.get();
    const col = new Box().flexCol().padY(4);
    for (const leaf of [...outline.leaves].sort((a, b) => a.label.localeCompare(b.label))) {
      const row = new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .padY(3)
        .padX(10)
        .cursor("pointer")
        .nowrap()
        .hover((s) => s.bg(accent(0.1)))
        .selected(
          computed(() => currentSig.get() === leaf.id),
          (s) => s.bg(accent(0.18)),
        )
        .child(new Icon((leaf.leafIcon || ICON_PAGE).replace(/^px-/, "")).w(14).h(14).opacity(0.7))
        .child(new Span().text(leaf.label))
        .onClick(() => select(leaf.id));
      col.child(row);
    }
    return col;
  });
  // Inline display, not the hidden attribute: cb-tree's self-adopted :host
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
    .child(new Box().grow().scrollY().child(tree).child(indexList));

  // ── Assembly ────────────────────────────────────────────────────────
  const split = new SplitView(
    leftPane,
    new Box().grow().minW(0).flexRow().items("stretch").child(frame),
    { persistKey: "help.sidebar.w", min: 150, max: 420 },
  )
    .grow()
    .minH(0);

  const root = new Window(cx.chrome).fill().minH(0).child(toolbar.flexNone()).child(split);

  async function navigate(value: string | null): Promise<void> {
    await helpIndex.ensureLoaded();
    outline = buildOutline(APPS, helpIndex);
    outlineTick.set(outlineTick.get() + 1);
    renderTree();
    select(value || helpHistory.current() || "welcome");
  }

  return { root, navigate };
}

export function buildHelpView(chrome: WindowChrome): HelpView {
  const { navigate, dispose } = mountView(chrome, helpView);
  return { navigate, dispose };
}
