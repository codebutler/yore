// Help — the documentation/help center, styled after the classic MSDN
// Library: a banner, a Back/Forward/Home toolbar, a tabbed left pane
// (Contents tree + alphabetical Index), and an article pane.
//
// Three kinds of content, one window:
//   Applications — one page per app that declares a `help` manifest field
//                  (a relative path to a markdown file).
//   Developer    — the project's reference docs (README + docs/*.md),
//                  surfaced at runtime, plus the Application Index and
//                  Scripting Reference generated from the registry (content.js).
//   System APIs  — every shared module in the js/ tree, grouped by directory
//                  from the committed sdk-index.json (built by
//                  scripts/build-help-index.mjs). Each page is generated from
//                  the module's own source at view time (api-doc.js), and
//                  inline mentions of known APIs are cross-linked.
//
// `show({ app })` / `show({ topic })` deep-links into a specific page so
// other apps can hand off to the right help page via loadAppModule("help").

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { APPS, loadAppModule } from "../../app-registry.js";
import { mdToHtml, wrapMarkdownHtml } from "../../markdown.js";
import { tooltip } from "../../tooltip.js";
import {
  appsWithHelp,
  appIndexMarkdown,
  scriptingRefMarkdown,
  welcomeMarkdown,
} from "./content.js";
import { linkifyInlineCode, moduleApiMarkdown, systemApiIndexMarkdown } from "./api-doc.js";

const APP_ID = "help";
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
const APP_CATEGORY_LABELS = {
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

// Build the Applications subtree grouped by category, matching the Start
// menu's folder organization.
function appsByCategoryTree() {
  const byCat = new Map();
  for (const a of appsWithHelp(APPS)) {
    const cat = a.category || a.kind;
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat).push(a);
  }
  const leafNodes = (list) =>
    /** @type {any[]} */ (
      [...list]
        .sort((x, y) => (x.label || x.id).localeCompare(y.label || y.id))
        .map((a) => ({ id: "app:" + a.id, label: a.label || a.id }))
    );
  const catLabel = (cat) => APP_CATEGORY_LABELS[cat] || cat.charAt(0).toUpperCase() + cat.slice(1);

  const out = [];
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

export function create() {
  /** @type {any} */ let tree = null;
  /** @type {HTMLElement|null} */ let indexList = null;
  /** @type {HTMLIFrameElement|null} */ let frame = null;
  /** @type {HTMLElement|null} */ let locator = null;
  /** @type {HTMLElement|null} */ let bannerSection = null;
  /** @type {Record<string, HTMLButtonElement>} */ const navBtns = {};

  // Loaded once from the committed SDK catalog. Derived lookups are rebuilt
  // alongside it.
  /** @type {any} */ let sdkIndex = null;
  const sysapiTitle = new Map(); // path → module title
  const sysapiGroupOf = new Map(); // path → group object
  const linkMap = new Map(); // token → help value (cross-reference links)

  let outline = [];
  const labelOf = new Map();
  const parentOf = new Map();
  let leaves = [];

  const expanded = new Set(["grp:apps", "grp:dev", "grp:sysapi"]);
  const back = [];
  const forward = [];
  let current = null;

  async function fetchText(path) {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  async function ensureIndex() {
    if (sdkIndex) return;
    try {
      sdkIndex = await (await fetch("js/apps/help/sdk-index.json")).json();
    } catch {
      sdkIndex = { groups: [] };
    }
    const nameCount = new Map();
    for (const group of sdkIndex.groups) {
      for (const mod of group.modules) {
        sysapiTitle.set(mod.path, mod.title);
        sysapiGroupOf.set(mod.path, group);
        for (const name of mod.exports || []) nameCount.set(name, (nameCount.get(name) || 0) + 1);
      }
    }
    for (const group of sdkIndex.groups) {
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
  function sysapiSeeAlso(path) {
    const group = sysapiGroupOf.get(path);
    const refs = (group?.modules || [])
      .filter((m) => m.path !== path)
      .slice(0, 8)
      .map((m) => ({ title: m.title, value: "sysapi:" + m.path }));
    refs.push({ title: "Cross-App Scripting", value: "doc:docs/cross-app-scripting.md" });
    return refs;
  }

  function seeAlsoFooter(refs) {
    if (!refs.length) return "";
    return (
      "\n\n## See also\n\n" + refs.map((r) => `- [${r.title}](help://${r.value})`).join("\n") + "\n"
    );
  }

  // value → Promise<markdown string>
  async function loadMarkdown(value) {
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
        seeAlso: sysapiSeeAlso(path),
      });
    }
    return `# Not found\n\nNo help topic named \`${value}\`.`;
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

  // The Contents outline. Branch nodes (with `children`) are non-navigable —
  // clicking expands them; only leaves load a page.
  function buildOutline() {
    outline = [
      { id: "welcome", label: "Welcome", leafIcon: "px-home" },
      {
        id: "grp:apps",
        label: "Applications",
        children: appsByCategoryTree(),
      },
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
    (function walk(/** @type {any[]} */ nodes, /** @type {string|null} */ parent) {
      for (const n of nodes) {
        labelOf.set(n.id, n.label);
        if (parent) parentOf.set(n.id, parent);
        if (Array.isArray(n.children)) walk(n.children, n.id);
        else leaves.push(n);
      }
    })(outline, null);
  }

  // Build cb-tree nodes from the outline, choosing the book/page glyph from
  // the current expanded state so collapsed sections show a closed book.
  function toNodes(nodes) {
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

  function renderTree() {
    if (!tree) return;
    tree.nodes = toNodes(outline);
    tree.expanded = expanded;
    tree.value = current;
  }

  function buildIndex() {
    if (!indexList) return;
    indexList.textContent = "";
    for (const leaf of [...leaves].sort((a, b) => a.label.localeCompare(b.label))) {
      const row = document.createElement("div");
      row.className = "help-index-row";
      row.dataset.id = leaf.id;
      const ic = document.createElement("span");
      ic.className = "px-icon " + (leaf.leafIcon || ICON_PAGE);
      const label = document.createElement("span");
      label.textContent = leaf.label;
      row.append(ic, label);
      row.addEventListener("click", () => select(leaf.id));
      indexList.appendChild(row);
    }
  }

  function ancestors(value) {
    const chain = [];
    let p = parentOf.get(value);
    while (p) {
      chain.push(p);
      p = parentOf.get(p);
    }
    return chain;
  }

  function breadcrumb(value) {
    return [...ancestors(value).reverse(), value]
      .map((id) => labelOf.get(id))
      .filter(Boolean)
      .join(" › ");
  }

  function updateNav() {
    if (navBtns.back) navBtns.back.disabled = back.length === 0;
    if (navBtns.forward) navBtns.forward.disabled = forward.length === 0;
  }

  async function renderContent(value) {
    if (!frame) return;
    let md;
    try {
      md = await loadMarkdown(value);
    } catch (err) {
      md = `# Couldn't load this page\n\n\`\`\`\n${String(err)}\n\`\`\``;
    }
    // Stale-guard: a faster click may have moved on while we awaited.
    if (current !== value || !frame) return;
    frame.srcdoc = wrapMarkdownHtml(mdToHtml(linkifyInlineCode(md, linkMap)));
  }

  // The top-level section a topic lives under (its outermost ancestor, or
  // itself if it's a top-level leaf like Welcome).
  function sectionLabel(value) {
    const chain = ancestors(value);
    const top = chain.length ? chain[chain.length - 1] : value;
    return labelOf.get(top) || "";
  }

  // Reflect the active topic in the tree, the Index list, the banner section,
  // and the locator.
  function syncSelection(value) {
    for (const id of ancestors(value)) expanded.add(id);
    renderTree();
    if (indexList) {
      for (const row of indexList.querySelectorAll(".help-index-row")) {
        row.classList.toggle("is-selected", /** @type {HTMLElement} */ (row).dataset.id === value);
      }
    }
    if (bannerSection) bannerSection.textContent = sectionLabel(value);
    if (locator) locator.textContent = breadcrumb(value);
  }

  // Central navigation. `push` records history (off for back/forward replay).
  function select(value, push = true) {
    if (value === current) return;
    if (push && current != null) {
      back.push(current);
      forward.length = 0;
    }
    current = value;
    syncSelection(value);
    updateNav();
    renderContent(value);
  }

  function replay(value) {
    current = value;
    syncSelection(value);
    updateNav();
    renderContent(value);
  }

  function goBack() {
    if (!back.length) return;
    forward.push(current);
    replay(back.pop());
  }

  function goForward() {
    if (!forward.length) return;
    back.push(current);
    replay(forward.pop());
  }

  // help:// links inside the rendered page route back into the tree; http(s)
  // links open in the browser. The iframe is sandboxed without allow-scripts,
  // so we read its DOM (allow-same-origin) and delegate clicks.
  function wireFrameLinks() {
    if (!frame) return;
    frame.addEventListener("load", () => {
      const doc = frame?.contentDocument;
      if (!doc) return;
      doc.addEventListener("click", (e) => {
        const a = /** @type {HTMLElement} */ (e.target)?.closest?.("a");
        if (!a) return;
        const href = a.getAttribute("href") || "";
        if (href.startsWith("help://")) {
          e.preventDefault();
          select(href.slice("help://".length));
        } else if (/^https?:\/\//.test(href)) {
          e.preventDefault();
          loadAppModule("surf").then((m) => m?.openUrl?.(href) ?? m?.show?.());
        }
      });
    });
  }

  function setup(win, root) {
    tree = root.querySelector(".help-tree");
    indexList = root.querySelector(".help-index");
    frame = root.querySelector(".help-frame");
    locator = root.querySelector(".help-locator");
    bannerSection = root.querySelector(".help-banner-section");

    for (const btn of root.querySelectorAll(".help-nav-btn")) {
      navBtns[btn.dataset.act] = btn;
    }
    tooltip(navBtns.back, "Back");
    tooltip(navBtns.forward, "Forward");
    tooltip(navBtns.home, "Home");
    navBtns.back.addEventListener("click", goBack);
    navBtns.forward.addEventListener("click", goForward);
    navBtns.home.addEventListener("click", () => select("welcome"));

    tree.addEventListener("tree-select", (e) => {
      if (e.detail?.kind === "leaf") select(e.detail.id);
    });
    tree.addEventListener("tree-toggle", (e) => {
      if (e.detail?.expanded) expanded.add(e.detail.id);
      else expanded.delete(e.detail.id);
      renderTree();
    });

    const tabs = root.querySelector(".help-tabs");
    tabs?.addEventListener("tab-change", (e) => {
      const idx = e.detail?.value === "index";
      if (indexList) indexList.hidden = !idx;
      if (tree) tree.hidden = idx;
    });

    buildIndex();
    renderTree();
    wireFrameLinks();
  }

  function targetValue(opts) {
    if (!opts) return null;
    if (opts.topic) return opts.topic;
    if (opts.app && APPS[opts.app]?.help) return "app:" + opts.app;
    return null;
  }

  async function show(opts) {
    await ensureIndex();
    buildOutline();
    const win = await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      width: 820,
      height: 560,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/help/template.html", "tpl-help"),
      setup,
    });
    showWindowGroup(win);
    select(targetValue(opts) || current || "welcome");
  }

  function hide() {
    const win = getSingletonWindow(APP_ID);
    if (win) hideWindowGroup(win);
  }

  function isVisible() {
    const win = getSingletonWindow(APP_ID);
    return !!(win && !win.classList.contains("minimized"));
  }

  return { show, hide, isVisible };
}
