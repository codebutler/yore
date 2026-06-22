// Help — the documentation/help center.
//
// Two audiences, one window (a cb-sidebar rail + a sandboxed iframe that
// renders markdown via js/markdown.js):
//
//   Applications — one help page per app that declares a `help` manifest
//                  field (a relative path to a markdown file). The rail is
//                  built by iterating the registry, so an app gets a help
//                  entry just by shipping the field + file.
//   Developer    — the project's reference docs (README + docs/*.md),
//                  surfaced live at runtime, plus two pages generated from
//                  the registry itself (Application Index, Scripting
//                  Reference — see content.js).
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
import {
  appsWithHelp,
  appIndexMarkdown,
  scriptingRefMarkdown,
  welcomeMarkdown,
} from "./content.js";
import { moduleApiMarkdown, systemApiIndexMarkdown } from "./api-doc.js";

const APP_ID = "help";
const TITLE = "Help";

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

// Flat path → title lookup + the catalog shape the overview page wants.
const SYSAPI_TITLES = new Map(SYSTEM_APIS.flatMap((s) => s.items.map((it) => [it.path, it.title])));
const SYSAPI_CATALOG = SYSTEM_APIS.map((s) => ({
  group: s.group,
  items: s.items.map((it) => ({ title: it.title, value: "sysapi:" + it.path, blurb: it.blurb })),
}));

// Curated developer docs surfaced from the repo's markdown. Paths are
// relative (previews/Pages serve from a subpath — no leading slash).
const DEV_DOCS = [
  { value: "doc:README.md", title: "Overview (README)", path: "README.md" },
  {
    value: "doc:docs/cross-app-scripting.md",
    title: "Cross-App Scripting",
    path: "docs/cross-app-scripting.md",
  },
  {
    value: "doc:docs/pager-scripting.md",
    title: "Pager Bot Scripting",
    path: "docs/pager-scripting.md",
  },
  { value: "doc:docs/terminal.md", title: "Terminal Protocol", path: "docs/terminal.md" },
  { value: "doc:docs/linux.md", title: "Linux Runtime", path: "docs/linux.md" },
  { value: "doc:docs/dosbox-fs.md", title: "DOSBox Filesystem", path: "docs/dosbox-fs.md" },
];

export function create() {
  /** @type {HTMLElement|null} */ let nav = null;
  /** @type {HTMLIFrameElement|null} */ let frame = null;
  let currentValue = null;

  async function fetchText(path) {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  // value → Promise<markdown string>
  async function loadMarkdown(value) {
    if (value === "welcome") return welcomeMarkdown(appsWithHelp(APPS).length);
    if (value === "app-index") return appIndexMarkdown(APPS);
    if (value === "scripting-ref") return scriptingRefMarkdown(APPS);
    if (value.startsWith("app:")) {
      const id = value.slice(4);
      const help = APPS[id]?.help;
      if (!help) return `# ${APPS[id]?.label || id}\n\nNo help available for this app yet.`;
      return fetchText(help);
    }
    if (value.startsWith("doc:")) return fetchText(value.slice(4));
    if (value === "system-apis") return systemApiIndexMarkdown(SYSAPI_CATALOG);
    if (value.startsWith("sysapi:")) {
      const path = value.slice("sysapi:".length);
      const source = await fetchText(path);
      return moduleApiMarkdown({ title: SYSAPI_TITLES.get(path) || path, path, source });
    }
    return `# Not found\n\nNo help topic named \`${value}\`.`;
  }

  async function navigate(value) {
    if (!frame) return;
    currentValue = value;
    if (nav) /** @type {any} */ (nav).value = value;
    let md;
    try {
      md = await loadMarkdown(value);
    } catch (err) {
      md = `# Couldn't load this page\n\n\`\`\`\n${String(err)}\n\`\`\``;
    }
    // Stale-guard: a faster click may have moved on while we awaited.
    if (currentValue !== value || !frame) return;
    frame.srcdoc = wrapMarkdownHtml(mdToHtml(md));
  }

  // help:// links inside the rendered page route back into the rail; http(s)
  // links open in the browser. The iframe is sandboxed without
  // allow-scripts, so we read its DOM (allow-same-origin) and delegate clicks.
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
          navigate(href.slice("help://".length));
        } else if (/^https?:\/\//.test(href)) {
          e.preventDefault();
          loadAppModule("surf").then((m) => m?.openUrl?.(href) ?? m?.show?.());
        }
      });
    });
  }

  function addSection(header) {
    const sec = document.createElement("cb-sidebar-section");
    if (header) sec.setAttribute("header", header);
    nav?.appendChild(sec);
    return sec;
  }

  function addItem(section, value, label) {
    const it = document.createElement("cb-sidebar-item");
    it.setAttribute("value", value);
    it.textContent = label;
    section.appendChild(it);
  }

  function buildNav() {
    if (!nav) return;
    nav.textContent = "";

    const top = addSection("");
    addItem(top, "welcome", "Welcome");

    const appsSec = addSection("Applications");
    for (const a of appsWithHelp(APPS)) addItem(appsSec, "app:" + a.id, a.label || a.id);

    const devSec = addSection("Developer");
    addItem(devSec, "app-index", "Application Index");
    addItem(devSec, "scripting-ref", "Scripting Reference");
    for (const d of DEV_DOCS) addItem(devSec, d.value, d.title);

    const apiSec = addSection("System APIs");
    addItem(apiSec, "system-apis", "Overview");
    for (const section of SYSTEM_APIS)
      for (const it of section.items) addItem(apiSec, "sysapi:" + it.path, it.title);

    nav.addEventListener("sidebar-change", (e) => {
      const value = /** @type {CustomEvent} */ (e).detail?.value;
      if (value) navigate(value);
    });
  }

  function setup(win, root) {
    nav = root.querySelector(".help-nav");
    frame = root.querySelector(".help-frame");
    buildNav();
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
      width: 760,
      height: 520,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/help/template.html", "tpl-help"),
      setup,
    });
    showWindowGroup(win);
    const value = targetValue(opts) || currentValue || "welcome";
    navigate(value);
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
