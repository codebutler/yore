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

import {
  Window,
  Box,
  Label,
  Icon,
  Tabs,
  Toolbar,
  Tree,
  Widget,
  signal,
  computed,
  effect,
  bindWidget,
  accent,
  fg,
  type TreeNode,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { APPS as APPS_RAW, loadAppModule } from "../../app-registry.js";

// The registry's inferred literal type has no string index — the help pages
// look apps up dynamically by id.
const APPS = APPS_RAW as Record<
  string,
  { label?: string; help?: string; verbs?: object; category?: string; kind?: string }
>;
import { mdToHtml, wrapMarkdownHtml } from "../../markdown.js";
import {
  appsWithHelp,
  appIndexMarkdown,
  scriptingRefMarkdown,
  welcomeMarkdown,
} from "./content.js";
import { linkifyInlineCode, moduleApiMarkdown, systemApiIndexMarkdown } from "./api-doc.js";
import { wireFrameLinks, setFrameContent } from "./frame-links.js";

const TITLE = "Help";

// Tree icons — the MSDN book metaphor: open book for an expanded section,
// closed book for a collapsed one, a page for each topic.
const ICON_OPEN = "px-book";
const ICON_CLOSED = "px-notebook";
const ICON_PAGE = "px-file-text";

// Common verbs that aren't useful as unique cross-reference targets.
const LINK_STOPWORDS = new Set([
  "show",
  "hide",
  "create",
  "start",
  "stop",
  "open",
  "close",
  "load",
  "save",
  "update",
  "remove",
  "render",
  "reset",
  "init",
  "mount",
]);

// Curated developer docs surfaced from the repo's markdown. Paths are
// relative (previews/Pages serve from a subpath — no leading slash).
const DEV_DOCS = [
  { value: "doc:README.md", title: "Overview (README)" },
  { value: "doc:docs/cross-app-scripting.md", title: "Cross-App Scripting" },
  { value: "doc:docs/pager-scripting.md", title: "Pager Bot Scripting" },
  { value: "doc:docs/terminal.md", title: "Terminal Protocol" },
  { value: "doc:docs/linux.md", title: "Linux Runtime" },
  { value: "doc:docs/dosbox-fs.md", title: "DOSBox Filesystem" },
];

// App categories mirror the Start menu's /Apps folders (see CATEGORY_PATHS
// in app-registry.js). Ordered for display; `game`/`game-beta` are handled
// specially so Beta nests under Games like /Apps/Games/Beta.
const APP_CATEGORY_LABELS: Record<string, string> = {
  app: "Accessories",
  internet: "Internet",
  media: "Media",
  studio: "Studio",
  desk: "Desk",
  personal: "Personal",
  tool: "Tools",
  system: "System",
  setting: "Settings",
  game: "Games",
  "game-beta": "Beta",
};
const APP_CATEGORY_ORDER = [
  "app",
  "internet",
  "media",
  "studio",
  "desk",
  "personal",
  "tool",
  "system",
  "setting",
];

interface OutlineNode {
  id: string;
  label: string;
  leafIcon?: string;
  children?: OutlineNode[];
}
interface AppEntry {
  id: string;
  label?: string;
  category?: string;
  kind?: string;
}

// Build the Applications subtree grouped by category, matching the Start
// menu's folder organization.
function appsByCategoryTree(): OutlineNode[] {
  const byCat = new Map<string, AppEntry[]>();
  for (const a of appsWithHelp(APPS) as AppEntry[]) {
    const cat = a.category || a.kind || "app";
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat)!.push(a);
  }
  const leafNodes = (list: AppEntry[]): OutlineNode[] =>
    [...list]
      .sort((x, y) => (x.label || x.id).localeCompare(y.label || y.id))
      .map((a) => ({ id: "app:" + a.id, label: a.label || a.id }));
  const catLabel = (cat: string) =>
    APP_CATEGORY_LABELS[cat] || cat.charAt(0).toUpperCase() + cat.slice(1);

  const out: OutlineNode[] = [];
  const seen = new Set(["game", "game-beta"]);
  const ordered = [...APP_CATEGORY_ORDER, ...[...byCat.keys()].filter((c) => !seen.has(c))];
  for (const cat of ordered) {
    if (seen.has(cat)) continue;
    seen.add(cat);
    const list = byCat.get(cat);
    if (list?.length) {
      out.push({ id: "grp:appcat:" + cat, label: catLabel(cat), children: leafNodes(list) });
    }
  }
  // Games, with the Beta toys nested underneath (mirrors /Apps/Games/Beta).
  const games = byCat.get("game");
  const beta = byCat.get("game-beta");
  if (games?.length || beta?.length) {
    const children = games ? leafNodes(games) : [];
    if (beta?.length) {
      children.push({ id: "grp:appcat:game-beta", label: "Beta", children: leafNodes(beta) });
    }
    out.push({ id: "grp:appcat:game", label: "Games", children });
  }
  return out;
}

export interface HelpView {
  /** Deep-link into a topic (null → welcome, or keep the current page). */
  navigate(value: string | null): Promise<void>;
  dispose(): void;
}

interface SdkModule {
  path: string;
  title: string;
  blurb?: string;
  exports?: string[];
}
interface SdkGroup {
  id: string;
  label: string;
  modules: SdkModule[];
}

function helpView(cx: ViewCx): { root: Window; navigate(value: string | null): Promise<void> } {
  // Loaded once from the committed SDK catalog. Derived lookups are rebuilt
  // alongside it.
  let sdkIndex: { groups: SdkGroup[] } | null = null;
  const sysapiTitle = new Map<string, string>();
  const sysapiGroupOf = new Map<string, SdkGroup>();
  const linkMap = new Map<string, string>(); // token → help value (cross-links)

  let outline: OutlineNode[] = [];
  const labelOf = new Map<string, string>();
  const parentOf = new Map<string, string>();
  let leaves: OutlineNode[] = [];

  const expanded = new Set<string>(["grp:apps", "grp:dev", "grp:sysapi"]);
  const back: string[] = [];
  const forward: string[] = [];
  let current: string | null = null;

  const currentSig = signal<string | null>(null); // mirrors `current` for bindings
  const canBack = signal(false);
  const canForward = signal(false);
  const locatorText = signal("");
  const pane = signal("contents");
  const outlineTick = signal(0);

  async function fetchText(path: string): Promise<string> {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  async function ensureIndex(): Promise<void> {
    if (sdkIndex) return;
    try {
      sdkIndex = await (await fetch("js/apps/help/sdk-index.json")).json();
    } catch {
      sdkIndex = { groups: [] };
    }
    const nameCount = new Map<string, number>();
    for (const group of sdkIndex!.groups) {
      for (const mod of group.modules) {
        sysapiTitle.set(mod.path, mod.title);
        sysapiGroupOf.set(mod.path, group);
        for (const name of mod.exports || []) nameCount.set(name, (nameCount.get(name) || 0) + 1);
      }
    }
    for (const group of sdkIndex!.groups) {
      for (const mod of group.modules) {
        const value = "sysapi:" + mod.path;
        const base = mod.path.slice(mod.path.lastIndexOf("/") + 1);
        linkMap.set(base, value); // foo.js
        linkMap.set(mod.path, value); // js/foo.js
        for (const name of mod.exports || []) {
          // Only unambiguous, API-shaped names become links.
          if (nameCount.get(name) === 1 && name.length >= 4 && !LINK_STOPWORDS.has(name)) {
            linkMap.set(name, value);
          }
        }
      }
    }
  }

  // Cross-references for a System API page: a few sibling modules in the same
  // directory group, plus the scripting guide — the MSDN "See also" web.
  function sysapiSeeAlso(path: string) {
    const group = sysapiGroupOf.get(path);
    const refs: { title: string; value: string }[] = (group?.modules || [])
      .filter((m) => m.path !== path)
      .slice(0, 8)
      .map((m) => ({ title: m.title, value: "sysapi:" + m.path }));
    refs.push({ title: "Cross-App Scripting", value: "doc:docs/cross-app-scripting.md" });
    return refs;
  }

  function seeAlsoFooter(refs: { title: string; value: string }[]): string {
    if (!refs.length) return "";
    return (
      "\n\n## See also\n\n" + refs.map((r) => `- [${r.title}](help://${r.value})`).join("\n") + "\n"
    );
  }

  function sysapiCatalog() {
    return (sdkIndex?.groups || []).map((g) => ({
      group: g.label,
      items: g.modules.map((m) => ({
        title: m.title,
        value: "sysapi:" + m.path,
        blurb: m.blurb,
      })),
    }));
  }

  // value → Promise<markdown string>
  async function loadMarkdown(value: string): Promise<string> {
    if (value === "welcome") return welcomeMarkdown(appsWithHelp(APPS).length);
    if (value === "app-index") {
      return (
        appIndexMarkdown(APPS) +
        seeAlsoFooter([
          { title: "Scripting Reference", value: "scripting-ref" },
          { title: "System APIs", value: "system-apis" },
        ])
      );
    }
    if (value === "scripting-ref") {
      return (
        scriptingRefMarkdown(APPS) +
        seeAlsoFooter([
          { title: "Cross-App Scripting", value: "doc:docs/cross-app-scripting.md" },
          { title: "Application Index", value: "app-index" },
        ])
      );
    }
    if (value === "system-apis") return systemApiIndexMarkdown(sysapiCatalog());
    if (value.startsWith("app:")) {
      const id = value.slice(4);
      const help = APPS[id]?.help;
      if (!help) return `# ${APPS[id]?.label || id}\n\nNo help available for this app yet.`;
      const refs = [{ title: "Application Index", value: "app-index" }];
      if (APPS[id]?.verbs) refs.unshift({ title: "Scripting Reference", value: "scripting-ref" });
      return (await fetchText(help)) + seeAlsoFooter(refs);
    }
    if (value.startsWith("doc:")) return fetchText(value.slice(4));
    if (value.startsWith("sysapi:")) {
      const path = value.slice("sysapi:".length);
      const source = await fetchText(path);
      return moduleApiMarkdown({
        title: sysapiTitle.get(path) || path,
        path,
        source,
        // api-doc.js's JSDoc default (`seeAlso = []`) infers never[] — cast.
        seeAlso: sysapiSeeAlso(path) as never,
      });
    }
    return `# Not found\n\nNo help topic named \`${value}\`.`;
  }

  // The Contents outline. Branch nodes (with `children`) are non-navigable —
  // clicking expands them; only leaves load a page.
  function buildOutline(): void {
    outline = [
      { id: "welcome", label: "Welcome", leafIcon: "px-home" },
      { id: "grp:apps", label: "Applications", children: appsByCategoryTree() },
      {
        id: "grp:dev",
        label: "Developer Reference",
        children: [
          { id: "app-index", label: "Application Index" },
          { id: "scripting-ref", label: "Scripting Reference" },
          {
            id: "grp:guides",
            label: "Guides",
            children: DEV_DOCS.map((d) => ({ id: d.value, label: d.title })),
          },
        ],
      },
      {
        id: "grp:sysapi",
        label: "System APIs",
        children: [
          { id: "system-apis", label: "Overview" },
          ...(sdkIndex?.groups || []).map((g) => ({
            id: "grp:sysapi:" + g.id,
            label: g.label,
            children: g.modules.map((m) => ({ id: "sysapi:" + m.path, label: m.title })),
          })),
        ],
      },
    ];

    labelOf.clear();
    parentOf.clear();
    leaves = [];
    (function walk(nodes: OutlineNode[], parent: string | null) {
      for (const n of nodes) {
        labelOf.set(n.id, n.label);
        if (parent) parentOf.set(n.id, parent);
        if (Array.isArray(n.children)) walk(n.children, n.id);
        else leaves.push(n);
      }
    })(outline, null);
    outlineTick.set(outlineTick.get() + 1);
  }

  // Build cb-tree nodes from the outline, choosing the book/page glyph from
  // the current expanded state so collapsed sections show a closed book.
  function toNodes(nodes: OutlineNode[]): TreeNode[] {
    return nodes.map((n) => {
      if (Array.isArray(n.children)) {
        return {
          id: n.id,
          label: n.label,
          icon: expanded.has(n.id) ? ICON_OPEN : ICON_CLOSED,
          children: toNodes(n.children),
        };
      }
      return { id: n.id, label: n.label, icon: n.leafIcon || ICON_PAGE };
    });
  }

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
    tree.nodes(toNodes(outline)).expanded(expanded);
    if (current != null) tree.value(current);
  }

  function ancestors(value: string): string[] {
    const chain: string[] = [];
    let p = parentOf.get(value);
    while (p) {
      chain.push(p);
      p = parentOf.get(p);
    }
    return chain;
  }

  function breadcrumb(value: string): string {
    return [...ancestors(value).reverse(), value]
      .map((id) => labelOf.get(id))
      .filter(Boolean)
      .join(" › ");
  }

  const frame = new Widget("iframe")
    .attr("sandbox", "allow-same-origin")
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
      md = await loadMarkdown(value);
    } catch (err) {
      md = `# Couldn't load this page\n\n\`\`\`\n${String(err)}\n\`\`\``;
    }
    // Stale-guard: a faster click may have moved on while we awaited.
    if (current !== value) return;
    setFrameContent(frameEl as never, wrapMarkdownHtml(mdToHtml(linkifyInlineCode(md, linkMap))));
  }

  // Reflect the active topic in the tree, the Index list, the window title,
  // and the locator.
  function syncSelection(value: string): void {
    for (const id of ancestors(value)) expanded.add(id);
    renderTree();
    currentSig.set(value);
    const label = labelOf.get(value);
    cx.chrome.setTitle(label && value !== "welcome" ? `Help — ${label}` : TITLE);
    locatorText.set(breadcrumb(value));
  }

  // Central navigation. `push` records history (off for back/forward replay).
  function select(value: string, push = true): void {
    if (value === current) return;
    if (push && current != null) {
      back.push(current);
      forward.length = 0;
    }
    current = value;
    syncSelection(value);
    updateNav();
    void renderContent(value);
  }

  function replay(value: string): void {
    current = value;
    syncSelection(value);
    updateNav();
    void renderContent(value);
  }

  function updateNav(): void {
    canBack.set(back.length > 0);
    canForward.set(forward.length > 0);
  }

  cx.action("back", () => {
    if (!back.length) return;
    forward.push(current!);
    replay(back.pop()!);
  });
  cx.action("forward", () => {
    if (!forward.length) return;
    back.push(current!);
    replay(forward.pop()!);
  });
  cx.action("home", () => select("welcome"));

  // ── Toolbar ─────────────────────────────────────────────────────────
  // Plain buttons in cb-toolbar (base face + CSS hover); the [disabled]
  // opacity/cursor treatment was app CSS — expressed reactively here.
  const navBtn = (icon: string, tip: string, action: string, enabled: () => boolean) => {
    const b = new Widget("button")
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
    for (const leaf of [...leaves].sort((a, b) => a.label.localeCompare(b.label))) {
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
        .child(new Widget("span").text(leaf.label))
        .onClick(() => select(leaf.id));
      col.child(row);
    }
    return col;
  });
  // Inline display, not the hidden attribute: cb-tree's self-adopted :host
  // rule out-specifies the UA [hidden] rule (the classic style.css carried an
  // explicit `[hidden] { display: none }` override for the same reason).
  tree.bindVisible(computed(() => pane.get() !== "index"));
  indexList.bindVisible(computed(() => pane.get() === "index"));

  const leftPane = new Box()
    .flexNone()
    .w(210)
    .flexCol()
    .minH(0)
    .borderRight(fg(0.18))
    .bg(accent(0.04))
    .child(
      new Tabs(
        [
          { value: "contents", label: "Contents" },
          { value: "index", label: "Index" },
        ],
        pane,
      ).flexNone(),
    )
    .child(new Box().grow().scrollY().child(tree).child(indexList));

  // ── Assembly ────────────────────────────────────────────────────────
  const root = new Window(cx.chrome)
    .fill()
    .minH(0)
    .child(toolbar.flexNone())
    .child(
      new Box()
        .grow()
        .minH(0)
        .flexRow()
        .items("stretch")
        .child(leftPane)
        .child(new Box().grow().minW(0).flexRow().items("stretch").child(frame)),
    );

  async function navigate(value: string | null): Promise<void> {
    await ensureIndex();
    buildOutline();
    renderTree();
    select(value || current || "welcome");
  }

  return { root, navigate };
}

export function buildHelpView(chrome: WindowChrome): HelpView {
  const { navigate, dispose } = mountView(chrome, helpView);
  return { navigate, dispose };
}
