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
//   System APIs  — the shared `pc` SDK, each module page generated from its
//                  own source at view time (api-doc.js).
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
import { moduleApiMarkdown, systemApiIndexMarkdown } from "./api-doc.js";

const APP_ID = "help";
const TITLE = "Help";

// Tree icons — the MSDN book metaphor: open book for an expanded section,
// closed book for a collapsed one, a page for each topic.
const ICON_OPEN = "px-book";
const ICON_CLOSED = "px-notebook";
const ICON_PAGE = "px-file-text";

// Curated shared SDK modules, grouped. Each page is auto-generated from the
// module's source (header comment + exported signatures) at view time, so it
// can't drift from the code. Paths are relative (preview/Pages subpath).
const SYSTEM_APIS = [
  {
    group: "Windows & lifecycle",
    items: [
      { title: "Windows (mountWindow)", path: "js/app-mount.js", blurb: "create app windows" },
      { title: "Window actions", path: "js/window-actions.js", blurb: "show/hide/close/minimize" },
      { title: "Document windows", path: "js/document-window.js", blurb: "file-backed editors" },
    ],
  },
  {
    group: "UI primitives",
    items: [
      { title: "Dialogs", path: "js/dialog.js", blurb: "alert/confirm/prompt/custom" },
      { title: "Menus", path: "js/menu.js", blurb: "popup + context menus" },
      { title: "Notifications", path: "js/notify.js", blurb: "transient toasts" },
      { title: "Tooltips", path: "js/tooltip.js", blurb: "hover tooltips" },
      { title: "Tray icons", path: "js/taskbar/tray.js", blurb: "taskbar tray" },
      { title: "File picker", path: "js/file-picker.js", blurb: "pick a path" },
      { title: "Icons", path: "js/icon-glyph.js", blurb: "glyph painting" },
    ],
  },
  {
    group: "Data & events",
    items: [
      { title: "Virtual filesystem", path: "js/vfs/index.js", blurb: "read/write user files" },
      { title: "Event bus", path: "js/bus.js", blurb: "in-process pub/sub" },
      { title: "Identity", path: "js/identity.js", blurb: "the user's keypair" },
    ],
  },
  {
    group: "System & networking",
    items: [
      { title: "URL schemes", path: "js/url-schemes.js", blurb: "deep links between apps" },
      { title: "Networking", path: "js/network/index.js", blurb: "go online + P2P" },
      { title: "Time", path: "js/time.js", blurb: "mockable wall clock" },
      { title: "Audio", path: "js/audio.js", blurb: "shared AudioContext" },
    ],
  },
];

const SYSAPI_TITLES = new Map(SYSTEM_APIS.flatMap((s) => s.items.map((it) => [it.path, it.title])));
const SYSAPI_CATALOG = SYSTEM_APIS.map((s) => ({
  group: s.group,
  items: s.items.map((it) => ({ title: it.title, value: "sysapi:" + it.path, blurb: it.blurb })),
}));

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

// The Contents outline. Branch nodes (with `children`) are non-navigable —
// clicking expands them; only leaves load a page.
function buildOutline() {
  return [
    { id: "welcome", label: "Welcome", leafIcon: "px-home" },
    {
      id: "grp:apps",
      label: "Applications",
      children: appsWithHelp(APPS).map((a) => ({ id: "app:" + a.id, label: a.label || a.id })),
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
        ...SYSTEM_APIS.map((g) => ({
          id: "grp:sysapi:" + g.group,
          label: g.group,
          children: g.items.map((it) => ({ id: "sysapi:" + it.path, label: it.title })),
        })),
      ],
    },
  ];
}

export function create() {
  /** @type {any} */ let tree = null;
  /** @type {HTMLElement|null} */ let indexList = null;
  /** @type {HTMLIFrameElement|null} */ let frame = null;
  /** @type {HTMLElement|null} */ let locator = null;
  /** @type {Record<string, HTMLButtonElement>} */ const navBtns = {};

  const outline = buildOutline();
  // Flatten: id → label, child id → parent id, ordered list of leaf topics.
  const labelOf = new Map();
  const parentOf = new Map();
  const leaves = [];
  (function walk(/** @type {any[]} */ nodes, /** @type {string|null} */ parent) {
    for (const n of nodes) {
      labelOf.set(n.id, n.label);
      if (parent) parentOf.set(n.id, parent);
      if (Array.isArray(n.children)) walk(n.children, n.id);
      else leaves.push(n);
    }
  })(outline, null);

  // Top-level sections open by default so the tree shows its shape.
  const expanded = new Set(["grp:apps", "grp:dev", "grp:sysapi"]);
  const back = [];
  const forward = [];
  let current = null;

  async function fetchText(path) {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  // Cross-references for a System API page: its sibling modules in the same
  // group, plus the scripting guide — the MSDN "See Also" web.
  function sysapiSeeAlso(path) {
    const group = SYSTEM_APIS.find((g) => g.items.some((it) => it.path === path));
    const refs = (group?.items || [])
      .filter((it) => it.path !== path)
      .map((it) => ({ title: it.title, value: "sysapi:" + it.path }));
    refs.push({ title: "Cross-App Scripting", value: "doc:docs/cross-app-scripting.md" });
    return refs;
  }

  // value → Promise<markdown string>
  async function loadMarkdown(value) {
    if (value === "welcome") return welcomeMarkdown(appsWithHelp(APPS).length);
    if (value === "app-index") return appIndexMarkdown(APPS);
    if (value === "scripting-ref") return scriptingRefMarkdown(APPS);
    if (value === "system-apis") return systemApiIndexMarkdown(SYSAPI_CATALOG);
    if (value.startsWith("app:")) {
      const id = value.slice(4);
      const help = APPS[id]?.help;
      if (!help) return `# ${APPS[id]?.label || id}\n\nNo help available for this app yet.`;
      return fetchText(help);
    }
    if (value.startsWith("doc:")) return fetchText(value.slice(4));
    if (value.startsWith("sysapi:")) {
      const path = value.slice("sysapi:".length);
      const source = await fetchText(path);
      return moduleApiMarkdown({
        title: SYSAPI_TITLES.get(path) || path,
        path,
        source,
        seeAlso: sysapiSeeAlso(path),
      });
    }
    return `# Not found\n\nNo help topic named \`${value}\`.`;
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
    frame.srcdoc = wrapMarkdownHtml(mdToHtml(md));
  }

  // Reflect the active topic in the tree, the Index list, and the locator.
  function syncSelection(value) {
    for (const id of ancestors(value)) expanded.add(id);
    renderTree();
    if (indexList) {
      for (const row of indexList.querySelectorAll(".help-index-row")) {
        row.classList.toggle("is-selected", /** @type {HTMLElement} */ (row).dataset.id === value);
      }
    }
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

  function goBack() {
    if (!back.length) return;
    forward.push(current);
    current = back.pop();
    syncSelection(current);
    updateNav();
    renderContent(current);
  }

  function goForward() {
    if (!forward.length) return;
    back.push(current);
    current = forward.pop();
    syncSelection(current);
    updateNav();
    renderContent(current);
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
