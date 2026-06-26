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

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { appWindows } from "../../app-registry.js";
import { loadTemplate } from "../../template-loader.js";
import { wireSplitter } from "../../splitter.js";
import { tooltip } from "../../tooltip.js";
import { isMobile } from "../../mobile.js";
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
import { wireIframeNav } from "../../net-web/iframe-nav.js";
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

function isSurf(url) {
  return /^surf:\/\//i.test(url);
}
function isHttp(url) {
  return /^https?:\/\//i.test(url);
}
function hasScheme(url) {
  return /^[a-z][a-z0-9+.-]*:/i.test(url);
}

// ── Per-window instance factory ─────────────────────────────────────────

async function makeBrowserInstance(initialUrl) {
  const win = await mountWindow({
    app: "surf",
    title: "Surf",
    width: 760,
    height: 520,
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
  const frame = /** @type {HTMLIFrameElement} */ (root.querySelector(".browser-frame"));
  const urlInput = /** @type {HTMLInputElement} */ (root.querySelector(".browser-url"));
  const backBtn = root.querySelector('cb-tool-button[act="back"]');
  const forwardBtn = root.querySelector('cb-tool-button[act="forward"]');
  const form = root.querySelector(".browser-url-form");
  const throbber = /** @type {HTMLElement} */ (root.querySelector(".browser-throbber"));
  const sidebar = /** @type {any} */ (root.querySelector(".browser-sidebar"));
  const sidebarSplitter = /** @type {HTMLElement} */ (
    root.querySelector(".browser-sidebar-splitter")
  );
  const sidebarToggle = /** @type {HTMLButtonElement} */ (
    root.querySelector(".browser-sidebar-toggle")
  );
  const statusText = /** @type {HTMLElement} */ (root.querySelector(".browser-status-text"));

  // srcdoc content gets allow-same-origin (but NOT allow-scripts) so the
  // page can't run JS yet we can still read its DOM to intercept in-page
  // link clicks and route them through our own navigation.
  const SRCDOC_SANDBOX = "allow-same-origin allow-forms";
  const ASSET_SANDBOX = "";

  let activeValue = null; // sidebar selection: <pubkey>
  let sidebarVisible = (() => {
    try {
      const stored = localStorage.getItem(SIDEBAR_SHOWN_KEY);
      if (stored !== null) return stored !== "0";
    } catch {}
    // No stored preference: shown on desktop, hidden on mobile. The 168px
    // rail crowds out the address bar on a phone; the toggle reveals it.
    return !isMobile();
  })();

  function setLoading(isLoading) {
    throbber?.classList.toggle("is-loading", isLoading);
    throbber?.setAttribute("data-tooltip", isLoading ? "Loading…" : "Idle");
  }

  const back = [];
  const forward = [];
  let current = null;
  let pendingLoad = false;
  // A surf:// url awaiting connectivity — re-loaded automatically when the
  // web becomes reachable (see onReady / networkState subscriptions below).
  let pendingReload = null;

  // The URL bar shows a friendly form (surf://<hostname>/…) when blurred and
  // the real underlying address (surf://<pubkey>/…) when focused — like a
  // real browser. `current` carries {url, pubkey, hostname, path} for surf
  // pages; for local/blank pages just {url}.
  let editing = false;
  function displayUrl(cur) {
    if (!cur || !cur.url) return "";
    if (cur.pubkey && cur.hostname) return "surf://" + cur.hostname + (cur.path || "/");
    return cur.url;
  }
  function paintUrlBar() {
    if (!editing) urlInput.value = displayUrl(current);
  }
  urlInput.addEventListener("focus", () => {
    editing = true;
    urlInput.value = current?.url || "";
    urlInput.select();
  });
  urlInput.addEventListener("blur", () => {
    editing = false;
    paintUrlBar();
  });

  function setSrc(url) {
    frame.setAttribute("sandbox", ASSET_SANDBOX);
    frame.removeAttribute("srcdoc");
    frame.src = url;
  }
  function setSrcdoc(html) {
    frame.setAttribute("sandbox", SRCDOC_SANDBOX);
    frame.removeAttribute("src");
    frame.srcdoc = html;
  }

  function setLabel(label) {
    const next = label || "Surf";
    const titleEl = win.querySelector(".cb-title-label");
    if (titleEl?.firstChild) titleEl.firstChild.nodeValue = next;
    win.setAttribute("label", next);
  }

  function updateNavButtons() {
    backBtn.toggleAttribute("disabled", back.length === 0);
    forwardBtn.toggleAttribute("disabled", forward.length === 0);
  }

  // Render a page body into the frame. `isHtml` pages (.html) skip the
  // Markdown pass — the body is already HTML; the chrome wrapper still applies.
  function renderMarkdown(text, isHtml = false) {
    setSrcdoc(wrapPageDoc(text, { html: isHtml }));
  }

  // ── Sidebar (server discovery) ──────────────────────────────────────

  function makeSection(header) {
    const sec = document.createElement("cb-sidebar-section");
    if (header) sec.setAttribute("header", header);
    return sec;
  }
  function makeItem(value, label, subtitle) {
    const it = document.createElement("cb-sidebar-item");
    it.setAttribute("value", value);
    const lbl = document.createElement("span");
    lbl.className = "browser-server-name";
    lbl.textContent = label;
    it.appendChild(lbl);
    if (subtitle && subtitle !== label) {
      const sub = document.createElement("span");
      sub.className = "browser-server-host";
      sub.textContent = subtitle;
      it.appendChild(sub);
    }
    return it;
  }

  function renderSidebar() {
    while (sidebar.firstChild) sidebar.removeChild(sidebar.firstChild);

    const all = getServers();
    const me = all.find((s) => s.isSelf);
    const peers = all.filter((s) => !s.isSelf).sort((a, b) => a.hostname.localeCompare(b.hostname));

    if (me) {
      const mine = makeSection("My Site");
      mine.appendChild(makeItem(me.pubkey, me.hostname));
      sidebar.appendChild(mine);
    }

    const sec = makeSection("Servers");
    if (peers.length === 0) {
      const empty = document.createElement("div");
      empty.className = "browser-sidebar-empty";
      empty.textContent = "No servers found.";
      sec.appendChild(empty);
    } else {
      for (const s of peers) sec.appendChild(makeItem(s.pubkey, s.hostname));
    }
    sidebar.appendChild(sec);

    if (activeValue) sidebar.value = activeValue;
    updateStatus(peers.length);
  }

  // Statusbar count of discovered servers (peers, excluding your own site),
  // mirroring the sidebar's "Servers" section.
  function updateStatus(count) {
    const n = count ?? getServers().filter((s) => !s.isSelf).length;
    statusText.textContent = `${n} server${n === 1 ? "" : "s"}`;
  }

  // Show/hide the sidebar (+ its splitter) and reflect it on the toggle.
  function syncSidebar() {
    sidebar.hidden = !sidebarVisible;
    sidebarSplitter.hidden = !sidebarVisible;
    sidebarToggle.classList.toggle("is-active", sidebarVisible);
    sidebarToggle.setAttribute("aria-pressed", sidebarVisible ? "true" : "false");
    tooltip(sidebarToggle, sidebarVisible ? "Hide sidebar" : "Show sidebar");
  }

  // Resizable sidebar (persisted px width, shared across windows).
  wireSplitter(sidebarSplitter, {
    axis: "x",
    getSize: () => sidebar.getBoundingClientRect().width,
    setSize: (px) => {
      sidebar.style.flex = `0 0 ${px}px`;
      sidebar.style.width = px + "px";
    },
    min: 120,
    max: 360,
    persistKey: "surf.sidebar.w",
  });
  sidebarToggle.addEventListener("click", () => {
    sidebarVisible = !sidebarVisible;
    try {
      localStorage.setItem(SIDEBAR_SHOWN_KEY, sidebarVisible ? "1" : "0");
    } catch {}
    syncSidebar();
  });
  syncSidebar();

  // Each sidebar entry is a pubkey; navigate by pubkey (collision-free).
  // Self-requests loop back in the net-web layer (no special-casing here).
  sidebar.addEventListener("sidebar-change", (/** @type {CustomEvent} */ e) => {
    if (e.detail.value) navigate("surf://" + e.detail.value + "/");
  });

  // ── Loading ─────────────────────────────────────────────────────────

  async function load(url) {
    if (!editing) urlInput.value = url;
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
    if (current) {
      current.url = "surf://" + pubkey + pathWithQuery;
      current.pubkey = pubkey;
      current.path = pathWithQuery;
      current.hostname = hostnameFor(pubkey) || null;
    }
    paintUrlBar();
    setLabel(current?.hostname || authority);
    try {
      const page = await fetchPage(pubkey, path, query);
      pendingReload = null;
      if (current && page && typeof page.hostname === "string") {
        current.hostname = page.hostname; // server tells us its hostname
        paintUrlBar();
      }
      setLabel(current?.hostname || authority);
      renderMarkdown(
        typeof page?.body === "string" ? page.body : "",
        isHtmlPath(page?.path || path),
      );
    } catch (e) {
      const code = (e && e.code) || "";
      const label = current?.hostname || authority;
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
    urlInput.value = "";
    setLabel(null);
    current = null;
    activeValue = null;
    updateNavButtons();
  }

  // ── Navigation / history ────────────────────────────────────────────

  function normalizeInput(url) {
    if (url.startsWith("/")) return vfsToFileUrl(url);
    if (!hasScheme(url))
      return "surf://" + url.replace(/^\/+/, "") + (url.includes("/") ? "" : "/");
    return url;
  }

  async function navigate(url) {
    url = normalizeInput(url);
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

  // Highlight the matching sidebar item for the current URL.
  function syncSidebarSelection(url) {
    if (isSurf(url)) {
      try {
        const host = decodeURIComponent(new URL(url).hostname || "");
        activeValue = resolveHost(host);
      } catch {
        activeValue = null;
      }
    } else {
      activeValue = null;
    }
    if (activeValue) sidebar.value = activeValue;
  }

  // Clear the loading indicator when the iframe's new srcdoc has been parsed.
  // Link/form interception is wired separately via wireIframeNav below.
  frame.addEventListener("load", () => {
    setLoading(false);
    if (pendingLoad) pendingLoad = false;
  });

  // Route in-page navigation through Surf: links go through the navigator,
  // POST forms POST to the same peer, GET forms reload with a query string.
  wireIframeNav(frame, {
    onLink: onLinkClick,
    onPost: submitPost,
    onGet: (fields) => {
      // GET form: re-load the current page with the fields as the query string
      // (a safe, bookmarkable read — script sees them via Req.query("…")).
      if (!current || !current.url) return;
      let u;
      try {
        u = new URL(current.url);
      } catch {
        return;
      }
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(fields)) params.set(k, v);
      u.search = params.toString();
      navigate(u.href);
    },
  });

  // POST sends the fields in the request body and re-renders the same page in
  // place — the URL never changes and carries no data, so a reload is a plain
  // GET (no body) that can't repeat the mutation. The script reads the body
  // via Req.post("…").
  async function submitPost(fields) {
    if (!current || !current.pubkey) return;
    let path = "/";
    try {
      path = new URL(current.url).pathname || "/";
    } catch {
      /* keep "/" */
    }
    setLoading(true);
    try {
      const page = await fetchPost(current.pubkey, path, fields);
      if (page && typeof page.hostname === "string") {
        current.hostname = page.hostname;
        paintUrlBar();
      }
      renderMarkdown(
        typeof page?.body === "string" ? page.body : "",
        isHtmlPath(page?.path || path),
      );
    } catch (e) {
      const code = (e && e.code) || "";
      const label = current?.hostname || path;
      if (code === "EDISABLED") {
        const self = getServers().find((s) => s.isSelf);
        showDisabled(label, !!self && self.pubkey === current.pubkey);
      } else {
        showError(label, e);
      }
    } finally {
      setLoading(false);
    }
  }

  function onLinkClick(href) {
    if (isHttp(href)) {
      showUnsupported(href);
      return;
    }
    let resolved = href;
    try {
      resolved = new URL(href, current?.url || "").href;
    } catch {
      /* keep raw */
    }
    navigate(resolved);
  }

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

  // Initial sidebar + live updates (self-cleaning once the window closes).
  renderSidebar();
  const unsub = onServersChanged(() => {
    if (!win.isConnected) {
      unsub();
      return;
    }
    renderSidebar();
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

  return {
    win,
    navigate,
    setBlank,
    goBack,
    goForward,
    reload: () => (current ? load(current.url) : Promise.resolve()),
    get current() {
      return current;
    },
  };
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

  // ── Scripting verbs (manifest `verbs:` — docs/cross-app-scripting.md) ──
  // Surf is multi-instance; verbs act on the frontmost non-minimized window.
  function frontInstance() {
    const wins = appWindows("surf").filter(
      (w) => !w.classList.contains("minimized") && w._surfInstance,
    );
    const win = wins.find((w) => w.classList.contains("active")) || wins[wins.length - 1];
    if (!win) {
      const err = new Error("no Surf window is open");
      /** @type {any} */ (err).code = "APP_NOT_RUNNING";
      throw err;
    }
    return win._surfInstance;
  }

  async function open({ url }) {
    ensureNetworkForBrowse();
    let inst = null;
    try {
      inst = frontInstance();
    } catch {
      /* no window yet — open a fresh one below */
    }
    if (!inst) inst = await makeBrowserInstance();
    showWindowGroup(inst.win);
    await inst.navigate(url);
  }

  function currentUrl() {
    return frontInstance().current?.url || null;
  }

  async function back() {
    await frontInstance().goBack();
  }

  async function forward() {
    await frontInstance().goForward();
  }

  async function reload() {
    await frontInstance().reload();
  }

  return { show, hide, isVisible, openFile, openUrl, open, currentUrl, back, forward, reload };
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
