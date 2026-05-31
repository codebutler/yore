// Surf — a browser for the in-world web. Closed-loop: there is no real
// internet here. The URL bar accepts:
//   - surf://<host>/<path>   → a page served by a peer's web server
//                              (js/net-web). The host runs any `<?wren ?>`
//                              blocks before sending, so we only ever receive
//                              rendered output — markdown, or raw HTML for
//                              .html pages — never script source.
//   - file:///Home/…         → a local page (your own site, or any webpage
//                              record). Script blocks run locally so you
//                              see your hit counter tick while editing.
//   - a bare name            → treated as surf://<name>/
// A `/path` typed in the bar is normalized to file:// for display.
//
// The sidebar lists your own site plus every server discovered on the
// network (live). Authoring lives in a separate editor app — Surf is the
// read side.
//
// Multi-instance: every Start-menu launch / openFile / surf: link opens a
// fresh window with its own history + sidebar.
//
// Real pc-ui port: defineApp is singleton-only and doesn't fit a
// multi-instance browser app, so Surf drives mountWindow directly per
// window but builds each window's body declaratively via the pc-ui
// widget catalog — Box / VStack / HStack / Icon / Label / Sidebar /
// Toolbar / TextField / Webview / Statusbar / Button. Reactive state
// (createMutable inside the per-window closure) drives the URL-bar
// display, back/forward enabled flags, sidebar sections, throbber
// is-loading, statusbar server count, and the show/hide of the sidebar
// + splitter. The Webview body (src/srcdoc swaps, frame.load handler,
// in-page link interception) stays imperative and is captured via a
// ref; the splitter is wired against the divider via its own ref.
// The URL bar submits on Enter via the TextField's onKeyDown — no
// surrounding <form> needed.

import { createMutable } from "solid-js";
import {
  importCss,
  Box,
  HStack,
  VStack,
  Icon,
  Label,
  TextField,
  Sidebar,
  Statusbar,
  Toolbar,
  ToolButton,
  Button,
  Webview,
  styled,
} from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

// pc-ui's body wrapper sheet (defineApp's default). Multi-instance apps
// can't use defineApp, but they still want the `.pcui-app-body` reset /
// flex-column behavior — same pattern Filer / Page / Stickies use.
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { appWindows } from "../../app-registry.js";
import { wireSplitter } from "../../splitter.js";
import { tooltip } from "../../tooltip.js";
import { resolveAlias, stat as vfsStat, list as vfsList } from "../../vfs/index.js";
import { escapeHtml, wrapPageDoc, isHtmlPath } from "../../markdown.js";
import {
  getServers,
  onServersChanged,
  resolveHost,
  hostnameFor,
  fetchPage,
  fetchPost,
  ensureNetworkForBrowse,
  isReady,
  onReady,
} from "../../net-web/index.js";
import { networkState } from "../../network/index.js";

// ── URL helpers ─────────────────────────────────────────────────────────

function vfsToFileUrl(path) {
  return "file://" + path;
}

function fileUrlToVfs(url) {
  if (url.startsWith("file:///")) return "/" + url.slice("file:///".length);
  if (url.startsWith("file://")) return url.slice("file://".length) || "/";
  if (url.startsWith("/")) return url;
  return null;
}

// Sidebar visibility persists across windows (Surf is multi-instance, so this
// is global rather than per-window). The drag width persists via the splitter's
// own `persistKey`.
const SIDEBAR_SHOWN_KEY = "cb.surf.sidebarShown";

function getSidebarVisible() {
  try {
    return localStorage.getItem(SIDEBAR_SHOWN_KEY) !== "0";
  } catch {
    return true;
  }
}
function setSidebarVisiblePref(on) {
  try {
    localStorage.setItem(SIDEBAR_SHOWN_KEY, on ? "1" : "0");
  } catch {}
}

function isSurf(url) {
  return /^surf:\/\//i.test(url);
}
function isHttp(url) {
  return /^https?:\/\//i.test(url);
}
function hasSchemePart(url) {
  return /^[a-z][a-z0-9+.-]*:/i.test(url);
}

// ── styled() shapes ─────────────────────────────────────────────────────
// Module-top styled() helpers for the surf chrome. The throbber's
// `@keyframes surf-throbber-spin` is emitted as a global keyframe rule
// via injectGlobalCss below; emotion deduplicates the name on re-emit.

// Outer window body — fills the cb-window, column flex over the statusbar.
const BrowserBodyShell = styled(VStack, {
  width: "100%",
  height: "100%",
  minWidth: "320px",
  minHeight: "220px",
  boxSizing: "border-box",
});

// Sidebar | main content row, taking everything above the statusbar.
const BrowserContent = styled(HStack, {
  flex: "1 1 auto",
  minHeight: 0,
});

// Sidebar rail is a plain Sidebar widget; layout (width / flex) lives
// on the wrapper Box that holds it because Sidebar doesn't expose its
// own `style:` channel. The splitter writes inline flex/width to the
// wrapper element to override.

// Draggable 1px divider between the sidebar and the page. `.is-dragging`
// is set by js/splitter.js on pointerdown.
const SidebarSplitter = styled(Box, {
  flex: "0 0 1px",
  position: "relative",
  background: "rgb(var(--c-fg) / 0.18)",
  cursor: "var(--cursor-col-resize)",
  zIndex: 1,
  "&::before": {
    content: '""',
    position: "absolute",
    inset: "0 -4px",
  },
  "&:hover, &.is-dragging": {
    background: "rgb(var(--c-accent) / 0.6)",
  },
  "&[hidden]": { display: "none" },
});

// Main column on the right of the splitter — toolbar over webview.
const BrowserMain = styled(VStack, {
  flex: "1 1 auto",
  minWidth: 0,
});

// Toolbar + throbber strip.
const BrowserTopbar = styled(HStack, {
  alignItems: "stretch",
  flex: "0 0 auto",
});

// The Toolbar widget inside the topbar (back/fwd/reload/url/go).
// styled() wraps Toolbar with extra layout overrides. The Toolbar
// widget's own `pcui-toolbar` class would normally supply the
// `display: flex / align-items: center / gap: 4px / padding: 4px 6px /
// min-height: 30px / overflow: hidden` defaults — but the renderer's
// writeStyleProp() resets `el.className` after the class attr was
// stamped, dropping `pcui-toolbar` in the process. We restate the
// must-have defaults here so the chrome looks right without the class.
const BrowserToolbar = styled(Toolbar, {
  display: "flex",
  alignItems: "center",
  gap: "4px",
  padding: "4px 6px",
  minHeight: "30px",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
  background: "rgb(var(--c-accent) / 0.04)",
  boxSizing: "border-box",
  overflow: "hidden",
  flex: "1 1 auto",
  flexWrap: "nowrap",
  minWidth: 0,
});

// Nav button — geist-mono so the ←/→/⟳ glyphs match the URL bar.
// As with BrowserToolbar above, the renderer's writeStyleProp resets
// el.className after the class attr was stamped, so the underlying
// ToolButton's `cb-toolbar-btn` class gets wiped. Re-state the must-have
// defaults here.
const NavToolButton = styled(ToolButton, {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "6px",
  padding: "3px 10px",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.9)",
  cursor: "var(--cursor-pointer)",
  flex: "0 0 auto",
  minWidth: 0,
  letterSpacing: "0.04em",
  fontFamily: '"Geist Mono", monospace',
  fontSize: "16px",
  lineHeight: 1,
  "&:hover:not(:disabled)": { background: "rgb(var(--c-accent) / 0.12)" },
  "&:active:not(:disabled)": { background: "rgb(var(--c-accent) / 0.2)" },
  "&:disabled": {
    opacity: 0.4,
    cursor: "var(--cursor-default)",
    pointerEvents: "none",
  },
  "& .px-icon": { width: "14px", height: "14px" },
});

// URL-form wrapper — flex:1 makes it eat the toolbar's remaining width.
const UrlForm = styled(Box, {
  flex: 1,
  display: "flex",
  margin: 0,
});

// The URL input itself — flex:1 stretches to fill the form box.
const UrlField = styled(TextField, {
  flex: 1,
  fontFamily: '"Geist Mono", monospace',
  fontSize: "13px",
});

// Webview frame — fills the remaining main-column height.
const BrowserFrame = styled(Webview, {
  flex: "1 1 auto",
  width: "100%",
  border: 0,
  background: "var(--bg-window)",
  minHeight: 0,
});

// Throbber spin keyframes. Defined as an in-style @keyframes block on
// the throbber's own ruleset — emotion serializes it once into the
// per-window sheet keyed on the parent class hash. Spin animation is
// gated by the reactive `is-loading` class flip (see BrowserBody).
const THROBBER_KEYFRAMES = {
  "@keyframes surf-throbber-spin": {
    from: { transform: "rotateX(-12deg) rotateY(0deg)" },
    to: { transform: "rotateX(-12deg) rotateY(360deg)" },
  },
};

// Netscape-style throbber pinned to the window's right edge.
// `data-loading="1"` (set reactively via the `data-loading` attribute
// pass-through) + `:hover` trigger the spin via the `> [data-pcui="image"]`
// inner-glyph mask.
const Throbber = styled(Box, {
  ...THROBBER_KEYFRAMES,
  alignSelf: "stretch",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "0 10px",
  flex: "0 0 auto",
  color: "rgb(var(--c-accent) / 0.85)",
  background: "rgb(var(--c-accent) / 0.1)",
  borderLeft: "1px solid rgb(var(--c-accent) / 0.4)",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
  boxSizing: "border-box",
  perspective: "80px",
  '& > [data-pcui="image"]': {
    width: "18px",
    height: "18px",
    transformStyle: "preserve-3d",
  },
  '&[data-loading="1"] > [data-pcui="image"], &:hover > [data-pcui="image"]': {
    animation: "surf-throbber-spin 1.6s linear infinite",
  },
  '&:hover:not([data-loading="1"]) > [data-pcui="image"]': {
    animationDuration: "0.9s",
  },
  "&:hover": { cursor: "var(--cursor-pointer)" },
});

// Sidebar-toggle in the statusbar — borderless icon button with hover
// + `data-active` flip (set when sidebar is visible). Plain Box +
// onClick rather than Button so the chrome styles (border, padding,
// font) aren't fighting our overrides; the click semantics are still
// keyboard-accessible via the `role="button"` + tabindex.
const SidebarToggle = styled(Box, {
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  marginRight: "6px",
  padding: "1px 3px",
  border: 0,
  background: "transparent",
  color: "inherit",
  cursor: "var(--cursor-pointer)",
  "&:hover": { color: "rgb(var(--c-fg) / 0.85)" },
  '&[data-active="1"]': { color: "rgb(var(--c-accent))" },
  '& [data-pcui="image"]': {
    width: "15px",
    height: "15px",
  },
});

// Statusbar — tabular-num font for the "N servers" count.
const BrowserStatusbar = styled(Statusbar, {
  fontVariantNumeric: "tabular-nums",
});

// ── Per-window instance factory ─────────────────────────────────────────

async function makeBrowserInstance(initialUrl) {
  // Per-window reactive state — lives in this closure for the lifetime
  // of the window. No module-level state. The widgets read it via
  // function-valued props; closure helpers (load / navigate / submit)
  // mutate it directly.
  const state = createMutable({
    /** @type {{url: string, pubkey?: string, hostname?: string|null, path?: string}|null} */
    current: null,
    /** @type {string} display value for the URL bar */
    urlText: "",
    editing: false,
    canBack: false,
    canForward: false,
    loading: false,
    /** @type {string|null} sidebar selection — pubkey */
    activeValue: null,
    /** @type {Array<{pubkey: string, hostname: string, isSelf: boolean}>} */
    servers: getServers(),
    sidebarVisible: getSidebarVisible(),
  });

  // Imperative refs captured via the declarative body's ref callbacks.
  /** @type {HTMLIFrameElement|null} */
  let frame = null;
  /** @type {HTMLElement|null} */
  let sidebarEl = null;
  /** @type {HTMLElement|null} */
  let throbberEl = null;
  /** @type {HTMLButtonElement|null} */
  let sidebarToggleEl = null;

  // Non-reactive instance state (history, pending loads).
  const back = [];
  const forward = [];
  let pendingLoad = false;
  // A surf:// url awaiting connectivity — re-loaded automatically when the
  // web becomes reachable (see onReady / networkState subscriptions below).
  let pendingReload = null;

  // srcdoc content gets allow-same-origin (but NOT allow-scripts) so the
  // page can't run JS yet we can still read its DOM to intercept in-page
  // link clicks and route them through our own navigation.
  const SRCDOC_SANDBOX = "allow-same-origin allow-forms";
  const ASSET_SANDBOX = "";

  // The URL bar shows a friendly form (surf://<hostname>/…) when blurred and
  // the real underlying address (surf://<pubkey>/…) when focused — like a
  // real browser. `state.current` carries {url, pubkey, hostname, path} for
  // surf pages; for local/blank pages just {url}.
  function displayUrl(cur) {
    if (!cur || !cur.url) return "";
    if (cur.pubkey && cur.hostname) return "surf://" + cur.hostname + (cur.path || "/");
    return cur.url;
  }
  function paintUrlBar() {
    if (!state.editing) state.urlText = displayUrl(state.current);
  }

  function updateNavButtons() {
    state.canBack = back.length > 0;
    state.canForward = forward.length > 0;
  }

  function setLoading(isLoading) {
    state.loading = !!isLoading;
    if (throbberEl) tooltip(throbberEl, isLoading ? "Loading…" : "Idle");
  }

  function setSrc(url) {
    if (!frame) return;
    frame.setAttribute("sandbox", ASSET_SANDBOX);
    frame.removeAttribute("srcdoc");
    frame.src = url;
  }
  function setSrcdoc(html) {
    if (!frame) return;
    frame.setAttribute("sandbox", SRCDOC_SANDBOX);
    frame.removeAttribute("src");
    frame.srcdoc = html;
  }

  function setLabel(label) {
    const next = label || "Surf";
    win.setTitle(next);
  }

  // Render a page body into the frame. `isHtml` pages (.html) skip the
  // Markdown pass — the body is already HTML; the chrome wrapper still applies.
  function renderMarkdown(text, isHtml = false) {
    setSrcdoc(wrapPageDoc(text, { html: isHtml }));
  }

  // ── Sidebar (server discovery) ──────────────────────────────────────

  function buildSidebarSections() {
    const all = state.servers;
    const me = all.find((s) => s.isSelf);
    const peers = all
      .filter((s) => !s.isSelf)
      .sort((a, b) => a.hostname.localeCompare(b.hostname));
    /** @type {any[]} */
    const sections = [];
    if (me) {
      sections.push({
        header: "My Site",
        items: [{ value: me.pubkey, label: me.hostname }],
      });
    }
    sections.push({
      header: "Servers",
      items: peers.map((s) => ({ value: s.pubkey, label: s.hostname })),
    });
    return sections;
  }

  function serverCountText() {
    const n = state.servers.filter((s) => !s.isSelf).length;
    return `${n} server${n === 1 ? "" : "s"}`;
  }

  // ── Loading ─────────────────────────────────────────────────────────

  async function load(url) {
    if (!state.editing) state.urlText = url;
    pendingLoad = true;
    setLoading(true);
    syncSidebarSelection(url);

    if (isSurf(url)) {
      await loadSurf(url);
      return;
    }
    if (isHttp(url)) {
      showUnsupported(url);
      setLoading(false);
      return;
    }
    const vfsPath = fileUrlToVfs(url);
    if (vfsPath) {
      await loadLocal(url, vfsPath);
      return;
    }
    // Bare token with some other scheme we don't handle.
    showUnsupported(url);
    setLoading(false);
  }

  async function loadSurf(url) {
    let u;
    try {
      u = new URL(url);
    } catch {
      showNotFound(url);
      setLoading(false);
      return;
    }
    const authority = decodeURIComponent(u.hostname || u.pathname || "");
    const path = u.pathname && u.pathname !== "" ? u.pathname : "/";
    const query = {};
    for (const [k, v] of u.searchParams) query[k] = v;

    ensureNetworkForBrowse();
    const pubkey = resolveHost(authority);
    if (!pubkey) {
      // Can't resolve yet. While the web is still joining it's transient —
      // show Connecting and retry on ready; once ready it's a real miss.
      if (!isReady()) {
        pendingReload = url;
        showConnecting(authority);
      } else {
        pendingReload = null;
        showServerOffline(authority);
      }
      setLoading(false);
      return;
    }

    // Canonicalize the bar to the pubkey address; carry the hostname so the
    // blurred bar + titlebar can show the friendly name.
    const pathWithQuery = path + (u.search || "");
    if (state.current) {
      state.current = {
        url: "surf://" + pubkey + pathWithQuery,
        pubkey,
        path: pathWithQuery,
        hostname: hostnameFor(pubkey) || null,
      };
    }
    paintUrlBar();
    setLabel(state.current?.hostname || authority);
    try {
      const page = await fetchPage(pubkey, path, query);
      pendingReload = null;
      if (state.current && page && typeof page.hostname === "string") {
        state.current = { ...state.current, hostname: page.hostname }; // server tells us its hostname
        paintUrlBar();
      }
      setLabel(state.current?.hostname || authority);
      renderMarkdown(
        typeof page?.body === "string" ? page.body : "",
        isHtmlPath(page?.path || path),
      );
    } catch (e) {
      const code = (e && e.code) || "";
      const label = state.current?.hostname || authority;
      if (code === "EOFFLINE" || code === "ESEND") {
        // Room still joining → Connecting + retry when ready.
        pendingReload = url;
        showConnecting(label);
      } else if (code === "EDISABLED") {
        const self = getServers().find((s) => s.isSelf);
        pendingReload = null;
        showDisabled(label, !!self && self.pubkey === pubkey);
      } else {
        pendingReload = null;
        showError(label, e);
      }
    } finally {
      setLoading(false);
    }
  }

  async function loadLocal(url, vfsPath) {
    let entry = null;
    try {
      entry = (await resolveAlias(vfsPath)) ?? (await vfsStat(vfsPath));
    } catch {
      /* fall through */
    }

    if (entry && entry.type === "folder") {
      const home = await resolveLocalHome(vfsPath);
      if (home) {
        entry = home;
        vfsPath = home.path || vfsPath;
      }
    }

    if (entry && (entry.type === "webpage" || entry.type === "note")) {
      // file:// is a raw VFS view — render the stored markdown as-is, never
      // executing `<?wren ?>`. To run your own site's scripts, view it via
      // its surf://<pubkey>/ address ("My Site"), which loops back through
      // the host the same way a peer's request does.
      setLabel(entry.title || entry.name);
      if (typeof entry.body === "string") {
        renderMarkdown(entry.body, isHtmlPath(entry.path || entry.name || vfsPath));
      } else if (entry.file && entry.file.endsWith(".md")) {
        const text = await fetchText(entry.file);
        if (text == null) showNotFound(url);
        else renderMarkdown(text);
      } else if (entry.file) {
        setSrc(entry.file);
      } else {
        renderMarkdown("");
      }
      setLoading(false);
      return;
    }
    showNotFound(url);
    setLoading(false);
  }

  async function resolveLocalHome(folderPath) {
    let entries = [];
    try {
      entries = await vfsList(folderPath);
    } catch {
      return null;
    }
    const pages = entries.filter((e) => e.type === "webpage" || e.type === "note");
    const idx = pages.find((e) => /^index(\.\w+)?$/i.test(e.name));
    const pick = idx || pages[0];
    if (!pick) return null;
    try {
      return await vfsStat(pick.path);
    } catch {
      return null;
    }
  }

  async function fetchText(fileUrl) {
    try {
      const res = await fetch(fileUrl);
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.text();
    } catch {
      return null;
    }
  }

  function showNotFound(url) {
    setLabel("Not found");
    setSrcdoc(messageDoc("Not found", `<code>${escapeHtml(url)}</code> could not be loaded.`));
  }
  function showServerOffline(host) {
    setLabel("Server offline");
    setSrcdoc(
      messageDoc(
        "Server offline",
        `No server named <code>${escapeHtml(host)}</code> is online right now. It may be offline, or you may still be connecting.`,
      ),
    );
  }
  function showUnsupported(url) {
    setLabel("Surf");
    setSrcdoc(
      messageDoc(
        "Closed-loop web",
        `Surf only browses the in-world web. <code>${escapeHtml(url)}</code> points outside it.`,
      ),
    );
  }
  function showError(host, e) {
    setLabel("Error");
    setSrcdoc(
      messageDoc(
        "Couldn’t load page",
        `<code>${escapeHtml(host)}</code> returned <code>${escapeHtml((e && e.code) || "an error")}</code>.`,
      ),
    );
  }
  function showConnecting(label) {
    setLabel("Connecting…");
    setSrcdoc(
      messageDoc(
        "Connecting…",
        `Joining the network — <code>${escapeHtml(label)}</code> will load automatically once you're connected.`,
      ),
    );
  }
  function showOffline() {
    setLabel("Offline");
    setSrcdoc(messageDoc("You're offline", "Connect to the network to browse the in-world web."));
  }
  function showDisabled(label, isSelf) {
    setLabel("Not sharing");
    setSrcdoc(
      messageDoc(
        "Not sharing",
        isSelf
          ? "Your web site isn't being served. Turn on <b>Serve my web site</b> in Sharing settings."
          : `<code>${escapeHtml(label)}</code> isn't sharing a web site right now.`,
      ),
    );
  }

  function setBlank() {
    setSrcdoc(blankDoc());
    state.urlText = "";
    setLabel(null);
    state.current = null;
    state.activeValue = null;
    updateNavButtons();
  }

  // ── Navigation / history ────────────────────────────────────────────

  function normalizeInput(url) {
    if (url.startsWith("/")) return vfsToFileUrl(url);
    if (!hasSchemePart(url))
      return "surf://" + url.replace(/^\/+/, "") + (url.includes("/") ? "" : "/");
    return url;
  }

  async function navigate(url) {
    url = normalizeInput(url);
    if (state.current && state.current.url !== url) {
      back.push(state.current);
      forward.length = 0;
    }
    state.current = { url };
    updateNavButtons();
    await load(url);
  }

  async function goBack() {
    if (back.length === 0) return;
    if (state.current) forward.push(state.current);
    state.current = back.pop();
    updateNavButtons();
    await load(state.current.url);
  }
  async function goForward() {
    if (forward.length === 0) return;
    if (state.current) back.push(state.current);
    state.current = forward.pop();
    updateNavButtons();
    await load(state.current.url);
  }

  function submit() {
    const value = (state.urlText || "").trim();
    if (!value) return;
    navigate(value);
  }

  // Highlight the matching sidebar item for the current URL.
  function syncSidebarSelection(url) {
    if (isSurf(url)) {
      try {
        const host = decodeURIComponent(new URL(url).hostname || "");
        state.activeValue = resolveHost(host);
      } catch {
        state.activeValue = null;
      }
    } else {
      state.activeValue = null;
    }
  }

  function onLinkClick(href) {
    if (isHttp(href)) {
      showUnsupported(href);
      return;
    }
    let resolved = href;
    try {
      resolved = new URL(href, state.current?.url || "").href;
    } catch {
      /* keep raw */
    }
    navigate(resolved);
  }

  function onFormSubmit(method, fields) {
    if (method === "post") {
      submitPost(fields);
      return;
    }
    // GET form: re-load the current page with the fields as the query string
    // (a safe, bookmarkable read — script sees them via Req.query("…")).
    if (!state.current || !state.current.url) return;
    let u;
    try {
      u = new URL(state.current.url);
    } catch {
      return;
    }
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) params.set(k, v);
    u.search = params.toString();
    navigate(u.href);
  }

  // POST sends the fields in the request body and re-renders the same page in
  // place — the URL never changes and carries no data, so a reload is a plain
  // GET (no body) that can't repeat the mutation. The script reads the body
  // via Req.post("…").
  async function submitPost(fields) {
    if (!state.current || !state.current.pubkey) return;
    let path = "/";
    try {
      path = new URL(state.current.url).pathname || "/";
    } catch {
      /* keep "/" */
    }
    setLoading(true);
    try {
      const page = await fetchPost(state.current.pubkey, path, fields);
      if (page && typeof page.hostname === "string") {
        state.current = { ...state.current, hostname: page.hostname };
        paintUrlBar();
      }
      renderMarkdown(
        typeof page?.body === "string" ? page.body : "",
        isHtmlPath(page?.path || path),
      );
    } catch (e) {
      const code = (e && e.code) || "";
      const label = state.current?.hostname || path;
      if (code === "EDISABLED") {
        const self = getServers().find((s) => s.isSelf);
        showDisabled(label, !!self && self.pubkey === state.current.pubkey);
      } else {
        showError(label, e);
      }
    } finally {
      setLoading(false);
    }
  }

  // Declarative-body hooks — invoked by ref callbacks inside BrowserBody
  // to hand back imperative refs the closure needs. Defined before
  // mountWindow because the setup callback closes over `hooks`.
  const hooks = {
    onFrame: (el) => {
      frame = el;
      // In-page link interception: srcdoc is same-origin (no scripts), so we
      // can read the document and route <a> clicks through our navigator.
      el.addEventListener("load", () => {
        setLoading(false);
        if (pendingLoad) pendingLoad = false;
        let doc;
        try {
          doc = el.contentDocument;
        } catch {
          return;
        }
        if (!doc) return;
        doc.addEventListener("click", (e) => {
          const target = /** @type {HTMLElement} */ (e.target);
          const a = target.closest && target.closest("a[href]");
          if (!a) return;
          e.preventDefault();
          const href = a.getAttribute("href");
          if (href) onLinkClick(href);
        });
        doc.addEventListener("submit", (e) => {
          const t = /** @type {HTMLElement} */ (e.target);
          const formEl = /** @type {HTMLFormElement} */ (t && t.closest ? t.closest("form") : null);
          if (!formEl) return;
          e.preventDefault();
          const fields = {};
          for (const [k, v] of new FormData(formEl)) fields[k] = typeof v === "string" ? v : "";
          const method = (formEl.getAttribute("method") || "get").toLowerCase();
          onFormSubmit(method, fields);
        });
      });
    },
    onUrlInput: (el) => {
      el.addEventListener("focus", () => {
        state.editing = true;
        state.urlText = state.current?.url || "";
        el.select();
      });
      el.addEventListener("blur", () => {
        state.editing = false;
        paintUrlBar();
      });
    },
    onSidebar: (el) => {
      sidebarEl = el;
    },
    onSplitter: (el) => {
      // Resizable sidebar (persisted px width, shared across windows).
      wireSplitter(el, {
        axis: "x",
        getSize: () => sidebarEl?.getBoundingClientRect().width ?? 168,
        setSize: (px) => {
          if (!sidebarEl) return;
          sidebarEl.style.flex = `0 0 ${px}px`;
          sidebarEl.style.width = px + "px";
        },
        min: 120,
        max: 360,
        persistKey: "surf.sidebar.w",
      });
    },
    onThrobber: (el) => {
      throbberEl = el;
      tooltip(el, "Idle");
    },
    onSidebarToggle: (el) => {
      sidebarToggleEl = el;
      tooltip(el, state.sidebarVisible ? "Hide sidebar" : "Show sidebar");
    },
    onSidebarChange: (value) => {
      if (value) navigate("surf://" + value + "/");
    },
    onUrlChange: (value) => {
      state.urlText = value;
    },
    onSubmit: submit,
    onAction: (act) => {
      switch (act) {
        case "back":
          goBack();
          break;
        case "forward":
          goForward();
          break;
        case "reload":
          if (state.current) load(state.current.url);
          break;
        case "go":
          submit();
          break;
      }
    },
    onToggleSidebar: () => {
      state.sidebarVisible = !state.sidebarVisible;
      setSidebarVisiblePref(state.sidebarVisible);
      if (sidebarToggleEl) {
        tooltip(sidebarToggleEl, state.sidebarVisible ? "Hide sidebar" : "Show sidebar");
      }
    },
    sidebarSections: () => buildSidebarSections(),
    sidebarValue: () => state.activeValue,
    sidebarVisible: () => state.sidebarVisible,
    urlText: () => state.urlText,
    canBack: () => state.canBack,
    canForward: () => state.canForward,
    loading: () => state.loading,
    serverCountText: () => serverCountText(),
  };

  // Mount the window with a placeholder container; render() fills it
  // with the declarative body in setup().
  const win = await mountWindow({
    app: "surf",
    title: "Surf",
    width: 760,
    height: 520,
    isolated: true,
    styles: [appBodySheet],
    body: () => {
      const container = document.createElement("div");
      container.classList.add("pcui-app-body");
      return container;
    },
    setup: (mountedWin, root) => {
      const container = root.querySelector(".pcui-app-body");
      if (!container) throw new Error("[surf] body container missing after mount");
      const prevWin = activeWin.current;
      const prevCss = activeCss.current;
      activeWin.current = /** @type {any} */ (mountedWin);
      activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
      let dispose = null;
      try {
        dispose = render(() => BrowserBody(state, hooks), container);
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
      /** @type {any} */ (mountedWin)._surfDispose = dispose;
    },
  });

  // Initial sidebar + live updates (self-cleaning once the window closes).
  // The sidebar widget re-renders reactively off state.servers.
  const unsubServers = onServersChanged(() => {
    if (!win.isConnected) {
      unsubServers();
      return;
    }
    state.servers = getServers();
  });

  // Auto-retry a pending load when the web becomes reachable (room joined or
  // a peer appeared).
  const unsubReady = onReady(() => {
    if (!win.isConnected) {
      unsubReady();
      return;
    }
    if (pendingReload) load(pendingReload);
  });
  // A cancelled/failed dial turns a pending "Connecting…" into a real offline
  // error; coming online retries the pending load.
  const unsubNet = networkState.on((next, prev) => {
    if (!win.isConnected) {
      unsubNet();
      return;
    }
    if (prev === undefined) return;
    if (next === "online" && pendingReload) load(pendingReload);
    else if (next === "offline" && pendingReload) {
      pendingReload = null;
      showOffline();
    }
  });

  updateNavButtons();
  setBlank();

  if (initialUrl) await navigate(initialUrl);

  // Tear-down: the cb-window can disappear via the registry sweep (no
  // explicit lifecycle hook for that path), so observe document removal
  // and release closure-held resources when it happens.
  const obs = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      try {
        unsubServers();
      } catch {}
      try {
        unsubReady();
      } catch {}
      try {
        unsubNet();
      } catch {}
      try {
        /** @type {any} */ (win)._surfDispose?.();
      } catch {}
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });

  return { win, navigate };
}

// ── Declarative body (pc-ui widgets) ───────────────────────────────────
// Outer VStack: content row (sidebar | main split) over the statusbar.
// The toolbar / URL bar / Webview live inside the main column on the
// right. Reactive bindings flip the sidebar + splitter via `hidden`,
// the throbber via class, and the back/forward buttons via disabled.
function BrowserBody(state, hooks) {
  return BrowserBodyShell(
    null,
    BrowserContent(
      null,
      // Sidebar — pc-ui widget; absorbed the legacy cb-sidebar markup.
      // Wrapped in a Box that owns the rail width so the splitter's
      // imperative `setSize(px)` writes (which target the wrapper via
      // hooks.onSidebar) take effect on the same element. Hidden via the
      // `hidden` attribute when the toggle flips. `& > *` forces the
      // Sidebar child to fill the wrapper (its natural flex: 0 0 auto
      // would otherwise grow past the 168px rail).
      Box(
        {
          style: {
            flex: "0 0 168px",
            width: "168px",
            minWidth: 0,
            display: "flex",
            overflow: "hidden",
            "&[hidden]": { display: "none" },
            "& > *": { flex: "1 1 auto", minWidth: 0, width: "100%" },
            // Sidebar items stack name-over-host (children we'd add later).
            "& [data-pcui-sidebar-item]": {
              flexDirection: "column",
              alignItems: "flex-start",
              gap: 0,
            },
          },
          hidden: () => !hooks.sidebarVisible(),
          ref: hooks.onSidebar,
        },
        Sidebar({
          sections: hooks.sidebarSections,
          value: hooks.sidebarValue,
          onChange: hooks.onSidebarChange,
          ariaLabel: "Servers",
        }),
      ),
      SidebarSplitter({
        hidden: () => !hooks.sidebarVisible(),
        ref: hooks.onSplitter,
      }),
      BrowserMain(
        null,
        BrowserTopbar(
          null,
          BrowserToolbar(
            { onAction: (act) => hooks.onAction(act) },
            NavToolButton(
              {
                act: "back",
                "aria-label": "Back",
                disabled: () => !hooks.canBack(),
                ref: (el) => tooltip(el, "Back"),
              },
              Icon({ name: "px-arrow-left" }),
            ),
            NavToolButton(
              {
                act: "forward",
                "aria-label": "Forward",
                disabled: () => !hooks.canForward(),
                ref: (el) => tooltip(el, "Forward"),
              },
              Icon({ name: "px-arrow-right" }),
            ),
            NavToolButton(
              {
                act: "reload",
                ref: (el) => tooltip(el, "Reload"),
              },
              Icon({ name: "px-reload" }),
            ),
            // URL bar — Enter submits via onKeyDown (was wrapped in a
            // <form> previously; the Box replacement is layout only).
            UrlForm(
              null,
              UrlField({
                value: hooks.urlText,
                onInput: hooks.onUrlChange,
                onKeyDown: (e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    hooks.onSubmit();
                  }
                },
                placeholder: "Enter a server name or surf:// address",
                spellcheck: false,
                autocomplete: "off",
                ref: hooks.onUrlInput,
              }),
            ),
            NavToolButton(
              {
                act: "go",
                ref: (el) => tooltip(el, "Go"),
              },
              // CSS alias .px-enter-key resolves to corner-down-left.svg —
              // Icon resolves directly off the SVG basename, no alias layer.
              Icon({ name: "corner-down-left" }),
            ),
          ),
          // Throbber — reactive `data-loading` attribute flips the
          // spin (the styled() recipe targets `&[data-loading="1"]`).
          // Function-valued props are wrapped in a Solid effect by the
          // backend so the attribute write retracks on signal change.
          Throbber(
            {
              ref: hooks.onThrobber,
              "data-loading": () => (hooks.loading() ? "1" : null),
            },
            Icon({ name: "px-globe" }),
          ),
        ),
        BrowserFrame({
          referrerpolicy: "no-referrer",
          ref: hooks.onFrame,
        }),
      ),
    ),
    BrowserStatusbar(
      null,
      // Sidebar toggle — reactive `data-active` attribute flips the
      // active-color highlight (the styled() recipe targets
      // `&[data-active="1"]`). Function-valued props are wrapped in a
      // Solid effect by the backend so the attribute write retracks on
      // signal change.
      SidebarToggle(
        {
          role: "button",
          tabIndex: 0,
          "data-active": () => (hooks.sidebarVisible() ? "1" : null),
          "aria-pressed": () => (hooks.sidebarVisible() ? "true" : "false"),
          "aria-label": () => (hooks.sidebarVisible() ? "Hide sidebar" : "Show sidebar"),
          ref: hooks.onSidebarToggle,
          onClick: hooks.onToggleSidebar,
        },
        // CSS alias .px-sidebar resolves to v1/layout-sidebar-left.svg.
        Icon({ name: "pixelarticons/v1:layout-sidebar-left" }),
      ),
      Label({ text: hooks.serverCountText }),
    ),
  );
}

// ── Public surface ──────────────────────────────────────────────────────

export function create() {
  function isVisible() {
    return appWindows("surf").some((w) => !w.classList.contains("minimized"));
  }

  async function show(opts) {
    ensureNetworkForBrowse();
    const inst = await makeBrowserInstance(opts?.url);
    showWindowGroup(inst.win);
  }

  function hide() {
    for (const w of appWindows("surf")) {
      if (!w.classList.contains("minimized")) hideWindowGroup(w);
    }
  }

  async function openFile(entry) {
    const url = entry?.path ? vfsToFileUrl(entry.path) : entry?.file;
    if (!url) return;
    const inst = await makeBrowserInstance(url);
    showWindowGroup(inst.win);
  }

  // surf:// scheme entry point (js/url-schemes.js). Opens a fresh window
  // pointed at the link's target.
  async function openUrl(url) {
    const raw = typeof url === "string" ? url : (url && url.href) || "";
    ensureNetworkForBrowse();
    const inst = await makeBrowserInstance(raw);
    showWindowGroup(inst.win);
  }

  return { show, hide, isVisible, openFile, openUrl };
}

function blankDoc() {
  return messageDoc(
    "The in-world web",
    "Pick a server from the sidebar to visit it, type a computer name in the address bar, or open your own site under <b>My Site</b>.",
  );
}

function messageDoc(heading, html) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body { font-family: 'Geist Mono', monospace; padding: 32px 40px; color: rgb(40 60 120 / 0.75); background: #f2f6fa; line-height: 1.5; max-width: 640px; }
    h2 { font-weight: 600; margin: 0 0 12px; }
    code { background: rgb(40 70 140 / 0.08); padding: 2px 6px; border-radius: 2px; }
    @media (prefers-color-scheme: dark) {
      body { color: rgb(180 215 255 / 0.85); background: #151e2c; }
      code { background: rgb(120 180 255 / 0.12); }
    }
  </style></head><body><h2>${heading}</h2><p>${html}</p></body></html>`;
}
