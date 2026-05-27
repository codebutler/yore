// Browser — a windowed web browser. URL bar accepts:
//   - http(s)://...           → iframe loads via the Wayback Machine at
//                               2003-MM-DD (today's real month/day, year
//                               forced to 2003). The URL bar shows the
//                               original URL; the time-warp is silent.
//   - file:///Home/Documents/foo.md → markdown rendered via srcdoc. Pages
//                                     with inline body (e.g. the seeded
//                                     /Home/Shared welcome) and pages read
//                                     back from a peer over net-fs both
//                                     surface this way.
// Bare VFS paths typed in the bar are accepted as a convenience and
// normalized to file:// for display.
//
// Multi-instance: opening a page (file-opener.openEntry routes here via
// the registry's `opens: ['webpage']`) always spawns a fresh window. The
// Start menu's launch toggles a single "registry-owned" window so the
// icon's active-state has a deterministic answer.
//
// Markdown renderer is intentionally minimal — paragraphs, headings, bold,
// links, inline images.

import { importCss } from "../../css-import.js";
import { tooltip } from "../../tooltip.js";
// Adopted into each window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — Surf windows are isolated, so the
// loaded page's CSS can't leak into our chrome and ours can't leak out.
// Tokens/cursor vars still inherit through the shadow boundary. Kept as a
// promise; resolveAppSheets awaits it.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { appWindows } from "../../app-registry.js";
import { loadTemplate } from "../../template-loader.js";
import { resolveAlias, stat as vfsStat } from "../../vfs/index.js";
import { yyyymmdd } from "../../time.js";
import { escapeHtml, mdToHtml, wrapMarkdownHtml } from "../../markdown.js";

// ── URL helpers ─────────────────────────────────────────────────────────

// VFS path → file:// URL for display.
function vfsToFileUrl(path) {
  return "file://" + path;
}

// file:// URL or bare /path → VFS path. Returns null for non-file URLs.
function fileUrlToVfs(url) {
  if (url.startsWith("file:///")) return "/" + url.slice("file:///".length);
  if (url.startsWith("file://")) return url.slice("file://".length) || "/";
  if (url.startsWith("/")) return url;
  return null;
}

function isHttp(url) {
  return /^https?:\/\//i.test(url);
}

// Wayback Machine wrapper. The site reads as "browsing the 2003 web" —
// js/time.js owns the date stamp (real month/day, year pinned to 2003).
// Wayback redirects to the nearest snapshot if there's no exact match.
function waybackUrl(url) {
  return `https://web.archive.org/web/${yyyymmdd()}/${url}`;
}

// ── Per-window instance factory ─────────────────────────────────────────
//
// Surf is multi-window: every Start-menu launch and every openFile call
// gets a fresh window (no caching). Each window owns its own back/forward
// history via closures stashed on `win._surfInstance`.

async function makeBrowserInstance(initialUrl) {
  const win = await mountWindow({
    app: "surf",
    title: "Surf",
    width: 720,
    height: 480,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/surf/template.html", "tpl-surf"),
    setup: (mountedWin, root) => {
      mountedWin._surfInstance = wireUpInstance(mountedWin, root);
      mountedWin._surfInstance.setBlank();
    },
  });
  const inst = win._surfInstance;
  if (initialUrl) await inst.navigate(initialUrl);
  return inst;
}

function wireUpInstance(win, root) {
  // Each Surf window owns its own captured shadow root — body queries go
  // through `root`, never `win.querySelector`, so one window can't reach
  // into another's content. Chrome (titlebar) still lives in the light DOM.
  const frame = /** @type {HTMLIFrameElement} */ (root.querySelector(".browser-frame"));
  const urlInput = /** @type {HTMLInputElement} */ (root.querySelector(".browser-url"));
  const backBtn = root.querySelector('cb-tool-button[act="back"]');
  const forwardBtn = root.querySelector('cb-tool-button[act="forward"]');
  const reloadBtn = root.querySelector('cb-tool-button[act="reload"]');
  const goBtn = root.querySelector('cb-tool-button[act="go"]');
  const form = root.querySelector(".browser-url-form");
  const throbber = /** @type {HTMLElement} */ (root.querySelector(".browser-throbber"));

  // Tooltips: these elements live in the shadow root, so the global
  // data-tooltip scraper (which delegates off document) can't see them —
  // wire each directly via the per-element tooltip() API instead.
  if (throbber) tooltip(throbber, "Idle");
  if (backBtn) tooltip(backBtn, "Back");
  if (forwardBtn) tooltip(forwardBtn, "Forward");
  if (reloadBtn) tooltip(reloadBtn, "Reload");
  if (goBtn) tooltip(goBtn, "Go");

  function setLoading(isLoading) {
    throbber?.classList.toggle("is-loading", isLoading);
    if (throbber) tooltip(throbber, isLoading ? "Loading…" : "Idle");
  }

  const back = [];
  const forward = [];
  let current = null; // { url } — the canonical URL string in the bar
  // Set just before any programmatic load() so the resulting iframe
  // `load` event is recognized as ours, not a user link-click.
  let pendingLoad = false;

  // Real web pages need both flags so cookies/storage work on the loaded
  // origin and the page's own scripts run. Chrome warns that this combo
  // lets the iframe escape its sandbox — only relevant for same-origin
  // content, which the Wayback proxy is not.
  const SRC_SANDBOX =
    "allow-scripts allow-same-origin allow-popups allow-forms allow-popups-to-escape-sandbox";
  // srcdoc content is same-origin with us, so we deliberately drop
  // allow-same-origin (and scripts — our generated HTML has none).
  const SRCDOC_SANDBOX = "";

  function setSrc(url) {
    frame.setAttribute("sandbox", SRC_SANDBOX);
    frame.removeAttribute("srcdoc");
    frame.src = url;
  }
  function setSrcdoc(html) {
    frame.setAttribute("sandbox", SRCDOC_SANDBOX);
    frame.removeAttribute("src");
    frame.srcdoc = html;
  }

  function setLabel(label) {
    // Page title / URL only — the "Surf" app name reads in the taskbar
    // app icon, so doubling it up in the titlebar is just chrome noise.
    // Fall back to "Surf" only when there's literally nothing to show
    // (fresh blank page, pre-navigation). setTitle updates both the
    // rendered titlebar text and the `label` attribute (which the
    // taskbar's title observer watches).
    win.setTitle(label || "Surf");
  }

  function updateNavButtons() {
    // cb-tool-button isn't a form element, so .disabled doesn't reflect
    // to the attribute or trigger :disabled styling. Use the attribute.
    backBtn.toggleAttribute("disabled", back.length === 0);
    forwardBtn.toggleAttribute("disabled", forward.length === 0);
  }

  async function load(url) {
    urlInput.value = url;
    pendingLoad = true;
    setLoading(true);

    if (isHttp(url)) {
      setLabel(url);
      setSrc(waybackUrl(url));
      return;
    }

    const vfsPath = fileUrlToVfs(url);
    if (vfsPath) {
      let entry = null;
      try {
        entry = (await resolveAlias(vfsPath)) ?? (await vfsStat(vfsPath));
      } catch {
        /* fall through */
      }
      if (entry && entry.type === "webpage" && (entry.body || entry.file)) {
        setLabel(entry.title || entry.name);
        // Inline body wins over file URL — used by seeded/dynamic content
        // (e.g. /Home/Shared welcome) and by markdown read back from a
        // peer's VFS over net-fs (no same-origin URL to fetch).
        if (typeof entry.body === "string") {
          renderMarkdown(entry.body);
        } else if (entry.file.endsWith(".md")) {
          await loadMarkdown(entry.file);
        } else {
          setSrc(entry.file);
        }
        return;
      }
      showNotFound(url);
      return;
    }

    // Bare token — treat as a search-like fallback by trying https://.
    await navigate("https://" + url);
  }

  function renderMarkdown(text) {
    setSrcdoc(wrapMarkdownHtml(mdToHtml(text)));
  }

  async function loadMarkdown(fileUrl) {
    let text;
    try {
      const res = await fetch(fileUrl);
      if (!res.ok) throw new Error("HTTP " + res.status);
      text = await res.text();
    } catch {
      showNotFound(fileUrl);
      return;
    }
    renderMarkdown(text);
  }

  function showNotFound(url) {
    setLabel("Not found");
    setSrcdoc(notFoundDoc(url));
  }

  function setBlank() {
    setSrcdoc(blankDoc());
    urlInput.value = "";
    setLabel(null);
    current = null;
    updateNavButtons();
  }

  async function navigate(url) {
    // Normalize bare /paths to file:// form so the bar always shows a URL.
    if (url.startsWith("/")) url = vfsToFileUrl(url);
    if (current && current.url !== url) {
      back.push(current);
      forward.length = 0;
    }
    current = { url };
    updateNavButtons();
    await load(url);
  }

  async function goBack() {
    if (back.length === 0) return;
    if (current) forward.push(current);
    current = back.pop();
    updateNavButtons();
    await load(current.url);
  }

  async function goForward() {
    if (forward.length === 0) return;
    if (current) back.push(current);
    current = forward.pop();
    updateNavButtons();
    await load(current.url);
  }

  function submit() {
    const value = urlInput.value.trim();
    if (!value) return;
    navigate(value);
  }

  // Sync the URL bar + history when the user clicks a link inside the iframe.
  // Only works for same-origin pages; cross-origin (Wayback) throws on
  // contentWindow access and is silently skipped.
  frame.addEventListener("load", async () => {
    setLoading(false);
    if (pendingLoad) {
      pendingLoad = false;
      return;
    }
    let raw;
    try {
      raw = frame.contentWindow.location.href;
    } catch {
      return;
    }
    if (!raw || raw === "about:blank" || raw === "about:srcdoc") return;
    if (current && current.url === raw) return;
    if (current) back.push(current);
    forward.length = 0;
    current = { url: raw };
    urlInput.value = raw;
    setLabel(raw);
    updateNavButtons();
  });

  root
    .querySelector(".browser-toolbar")
    .addEventListener("toolbar-action", (/** @type {CustomEvent} */ e) => {
      switch (e.detail.act) {
        case "back":
          goBack();
          break;
        case "forward":
          goForward();
          break;
        case "reload":
          if (current) load(current.url);
          break;
        case "go":
          submit();
          break;
      }
    });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });

  updateNavButtons();

  return {
    win,
    navigate,
    setBlank,
    get current() {
      return current;
    },
  };
}

// ── Public surface ──────────────────────────────────────────────────────
//
// Surf opens a fresh window on every launch — Start menu, taskbar,
// openFile, all create a new browser instance. The registry tracks the
// live windows via appWindows('surf'); isVisible reports true when any
// of them is not minimized + not closed. Quitting the app sweeps every
// open Surf window via maybeQuit's resource cleanup.

export function create() {
  function isVisible() {
    return appWindows("surf").some((w) => !w.classList.contains("minimized"));
  }

  async function show(opts) {
    const inst = await makeBrowserInstance(opts?.url);
    showWindowGroup(inst.win);
  }

  // The taskbar "hide" for a multi-instance app like Surf is per-window
  // (driven by the individual task buttons). The aggregate hide() called
  // when the Start-menu icon toggles off minimizes every visible window
  // so re-launching them via the icon makes a fresh one rather than
  // un-minimizing them.
  function hide() {
    for (const w of appWindows("surf")) {
      if (!w.classList.contains("minimized")) hideWindowGroup(w);
    }
  }

  // File-opener entry point. Called by the registry's openFile adapter
  // when a `page` type is double-clicked, or when a shortcut whose target
  // resolves to a page is followed. Same fresh-window path as Start-menu
  // launch, just with an initial URL.
  async function openFile(entry) {
    const url = entry?.path ? vfsToFileUrl(entry.path) : entry?.file;
    if (!url) return;
    await makeBrowserInstance(url);
  }

  return { show, hide, isVisible, openFile };
}

function blankDoc() {
  return `<!doctype html><html><head><style>
    body { font-family: 'Geist Mono', monospace; padding: 32px; color: rgb(40 60 120 / 0.6); background: #f2f6fa; }
    @media (prefers-color-scheme: dark) {
      body { color: rgb(180 215 255 / 0.7); background: #151e2c; }
    }
  </style></head><body>about:blank</body></html>`;
}

function notFoundDoc(url) {
  return `<!doctype html><html><head><style>
    body { font-family: 'Geist Mono', monospace; padding: 32px; color: rgb(40 60 120 / 0.7); background: #f2f6fa; }
    code { background: rgb(40 70 140 / 0.08); padding: 2px 6px; border-radius: 2px; }
    @media (prefers-color-scheme: dark) {
      body { color: rgb(180 215 255 / 0.85); background: #151e2c; }
      code { background: rgb(120 180 255 / 0.1); }
    }
  </style></head><body>
    <h2>Not found</h2>
    <p><code>${escapeHtml(url)}</code> could not be loaded.</p>
  </body></html>`;
}
