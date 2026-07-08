// Surf view (sdk/gui toolkit, DOM-free) — a browser for the in-world web.
// Closed-loop: there is no real internet here. The URL bar accepts:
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
// read side. Multi-instance: every launch is a fresh window with its own
// history + sidebar (index.ts). DOM-owning wiring (iframe src/srcdoc,
// splitter, cb-sidebar.value, connected-guarded subs) lives in dom-host.js.

import {
  Window,
  Box,
  Label,
  Icon,
  Input,
  StatusBar,
  Toolbar,
  ToolButton,
  Widget,
  signal,
  computed,
  effect,
  bindWidget,
  accent,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { isMobile } from "../../mobile.js";
import { storage } from "../../app-state.js";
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
import {
  setFrameSrc,
  setFrameDoc,
  wireFrame,
  wireSidebarSplitter,
  setSidebarValue,
  subscribeWhileConnected,
} from "./dom-host.js";

// ── URL helpers ─────────────────────────────────────────────────────────

function vfsToFileUrl(path: string): string {
  return "file://" + path;
}

function fileUrlToVfs(url: string): string | null {
  if (url.startsWith("file:///")) return "/" + url.slice("file:///".length);
  if (url.startsWith("file://")) return url.slice("file://".length) || "/";
  if (url.startsWith("/")) return url;
  return null;
}

// Sidebar visibility persists across windows (Surf is multi-instance, so this
// is global rather than per-window). The drag width persists via the splitter's
// own `persistKey`.
const SIDEBAR_SHOWN_KEY = "cb.surf.sidebarShown";

function isSurf(url: string): boolean {
  return /^surf:\/\//i.test(url);
}
function isHttp(url: string): boolean {
  return /^https?:\/\//i.test(url);
}
function hasScheme(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url);
}

// The URL bar shows a friendly form (surf://<hostname>/…) when blurred and
// the real underlying address (surf://<pubkey>/…) when focused — like a
// real browser. `current` carries {url, pubkey, hostname, path} for surf
// pages; for local/blank pages just {url}.
interface Current {
  url: string;
  pubkey?: string | null;
  hostname?: string | null;
  path?: string | null;
}

interface ServerInfo {
  pubkey: string;
  hostname: string;
  isSelf?: boolean;
}
interface NetError {
  code?: string;
}
interface PageResult {
  body?: unknown;
  path?: string;
  hostname?: unknown;
}

// The classic per-app rules inline styles can't express: the throbber's
// spin keyframes and hover-driven animation, and the splitter's hit-area
// pseudo-element + `.is-dragging` state (a class js/splitter.js toggles).
const THROBBER_CSS = `
.surf-throbber { perspective: 80px; }
.surf-throbber .px-icon { transform-style: preserve-3d; }
.surf-throbber.is-loading .px-icon,
.surf-throbber:hover .px-icon { animation: surf-throbber-spin 1.6s linear infinite; }
.surf-throbber:hover:not(.is-loading) .px-icon { animation-duration: 0.9s; }
.surf-throbber:hover { cursor: var(--cursor-pointer); }
@keyframes surf-throbber-spin {
  from { transform: rotateX(-12deg) rotateY(0deg); }
  to { transform: rotateX(-12deg) rotateY(360deg); }
}`;
// Background lives here (not inline) so the hover/dragging class rules can
// override it — an inline background would always win.
const SPLITTER_CSS = `
.surf-splitter { background: rgb(var(--c-fg) / 0.18); }
.surf-splitter::before { content: ""; position: absolute; inset: 0 -4px; }
.surf-splitter:hover,
.surf-splitter.is-dragging { background: rgb(var(--c-accent) / 0.6); }`;

export interface SurfView {
  navigate(url: string): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): Promise<void>;
  currentUrl(): string | null;
  raise(): void;
  dispose(): void;
}

function surfView(cx: ViewCx): {
  root: Window;
  navigate(url: string): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): Promise<void>;
  currentUrl(): string | null;
  raise(): void;
} {
  const back: Current[] = [];
  const forward: Current[] = [];
  let current: Current | null = null;
  let pendingLoad = false;
  // A surf:// url awaiting connectivity — re-loaded automatically when the
  // web becomes reachable (see the onReady / networkState subscriptions).
  let pendingReload: string | null = null;
  let editing = false;
  let activeValue: string | null = null; // sidebar selection: <pubkey>
  let railEl: unknown = null; // the live cb-sidebar (re-captured per rebuild)
  let frameEl: unknown = null;

  const loading = signal(false);
  const canBack = signal(false);
  const canForward = signal(false);
  const serversTick = signal(0);
  const sidebarShown = signal(
    (() => {
      const stored = storage.get(SIDEBAR_SHOWN_KEY);
      if (stored !== null) return stored !== "0";
      // No stored preference: shown on desktop, hidden on mobile. The 168px
      // rail crowds out the address bar on a phone; the toggle reveals it.
      return !isMobile();
    })(),
  );

  const servers = (): ServerInfo[] => getServers() as ServerInfo[];

  function displayUrl(cur: Current | null): string {
    if (!cur || !cur.url) return "";
    if (cur.pubkey && cur.hostname) return "surf://" + cur.hostname + (cur.path || "/");
    return cur.url;
  }

  // ── URL bar ─────────────────────────────────────────────────────────
  // Bare Input + the base sheet's .cb-input-flat face — exactly the classic
  // control. The classic sheet ALSO declared Geist Mono 13px on .browser-url,
  // but that rule was dead (base.css `input[type="text"]`, 0-1-1, beats the
  // class) — the input really painted the base 14px VT323 face, so the port
  // adds only the flex sizing.
  const urlInput = new Input({ bare: true })
    .cls("cb-input-flat")
    .grow()
    .attr("spellcheck", "false")
    .attr("autocomplete", "off")
    .placeholder("Enter a server name or surf:// address");

  function paintUrlBar(): void {
    if (!editing) urlInput.value(displayUrl(current));
  }
  urlInput.on("focus", () => {
    editing = true;
    urlInput.value(current?.url || "");
    urlInput.selectAll();
  });
  urlInput.on("blur", () => {
    editing = false;
    paintUrlBar();
  });

  function setLoading(isLoading: boolean): void {
    loading.set(isLoading);
  }

  function setLabel(label: string | null): void {
    cx.chrome.setTitle(label || "Surf");
  }

  function updateNavButtons(): void {
    canBack.set(back.length > 0);
    canForward.set(forward.length > 0);
  }

  function setSrc(url: string): void {
    setFrameSrc(frameEl, url);
  }
  function setSrcdoc(html: string): void {
    setFrameDoc(frameEl, html);
  }

  // Render a page body into the frame. `isHtml` pages (.html) skip the
  // Markdown pass — the body is already HTML; the chrome wrapper still applies.
  function renderMarkdown(text: string, isHtml = false): void {
    setSrcdoc(wrapPageDoc(text, { html: isHtml }));
  }

  // ── Sidebar (server discovery) ──────────────────────────────────────

  function makeItem(value: string, label: string, active: string | null): Widget {
    const item = new Widget("cb-sidebar-item")
      .attr("value", value)
      // Server rows stack name-over-host (classic flex-direction override on
      // the light-DOM host element).
      .flexCol()
      .items("start")
      .gap(0);
    if (value === active) item.attr("active", "");
    item.child(new Widget("span").ellipsis().maxW("100%").text(label));
    return item;
  }

  // Rebuilds on server changes only; the current selection is applied
  // imperatively at navigation time (setSidebarValue), matching the classic
  // renderSidebar / sidebar.value split.
  const rail = bindWidget(() => {
    serversTick.get();
    const sb = new Widget("cb-sidebar").wFull().h("100%");
    sb.on("sidebar-change", (e) => {
      const value = (e as CustomEvent<{ value: string }>).detail?.value;
      if (value) void navigate("surf://" + value + "/");
    });

    const all = servers();
    const me = all.find((s) => s.isSelf);
    const peers = all.filter((s) => !s.isSelf).sort((a, b) => a.hostname.localeCompare(b.hostname));

    if (me) {
      sb.child(
        new Widget("cb-sidebar-section")
          .attr("header", "My Site")
          .child(makeItem(me.pubkey, me.hostname, activeValue)),
      );
    }

    const sec = new Widget("cb-sidebar-section").attr("header", "Servers");
    if (peers.length === 0) {
      sec.child(
        new Box().padY(4).padX(12).size(12).italic().color(fg(0.5)).text("No servers found."),
      );
    } else {
      for (const s of peers) sec.child(makeItem(s.pubkey, s.hostname, activeValue));
    }
    sb.child(sec);

    sb.hostEl((el) => {
      railEl = el;
    });
    return sb;
  });
  // The bindWidget wrapper is the flex item the splitter resizes (classic:
  // flex 0 0 168px on the rail itself). cb-sidebar fills it.
  const railWrap = rail.flexNone().w(168).minW(0).bindVisible(sidebarShown);

  // Statusbar count of discovered servers (peers, excluding your own site),
  // mirroring the sidebar's "Servers" section.
  const serverCount = computed(() => {
    serversTick.get();
    return servers().filter((s) => !s.isSelf).length;
  });

  const splitter = new Box()
    .cls("surf-splitter")
    .flexNone()
    .w(1)
    .relative()
    .cursor("col-resize")
    .z(1)
    .rootCss(SPLITTER_CSS)
    .bindVisible(sidebarShown);
  splitter.hostEl((sEl) =>
    railWrap.hostEl((wEl) => {
      wireSidebarSplitter(sEl, wEl);
    }),
  );

  const toggleBtn = new Widget("button")
    .attr("type", "button")
    .inlineFlex()
    .justify("center")
    .flexNone()
    .mR(6)
    .padY(1)
    .padX(3)
    .noBorder()
    .bg("transparent")
    .color("inherit")
    .cursor("pointer")
    .hover((s) => s.color(fg(0.85)))
    .selected(
      computed(() => sidebarShown.get()),
      (s) => s.color(accent(1)),
    )
    .bindAttr(
      "aria-pressed",
      computed(() => (sidebarShown.get() ? "true" : "false")),
    )
    .child(new Icon("sidebar").w(15).h(15))
    .onClick(() => {
      const next = !sidebarShown.get();
      sidebarShown.set(next);
      storage.set(SIDEBAR_SHOWN_KEY, next ? "1" : "0");
    });
  toggleBtn.own(
    effect(() => toggleBtn.tooltip(sidebarShown.get() ? "Hide sidebar" : "Show sidebar")),
  );

  // ── Loading ─────────────────────────────────────────────────────────

  async function load(url: string): Promise<void> {
    if (!editing) urlInput.value(url);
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

  async function loadSurf(url: string): Promise<void> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      showNotFound(url);
      setLoading(false);
      return;
    }
    const authority = decodeURIComponent(u.hostname || u.pathname || "");
    const path = u.pathname && u.pathname !== "" ? u.pathname : "/";
    const query: Record<string, string> = {};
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
      const page = (await fetchPage(pubkey, path, query)) as PageResult | null;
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
      const code = (e as NetError)?.code || "";
      const label = current?.hostname || authority;
      if (code === "EOFFLINE" || code === "ESEND") {
        // Room still joining → Connecting + retry when ready.
        pendingReload = url;
        showConnecting(label);
      } else if (code === "EDISABLED") {
        const self = servers().find((s) => s.isSelf);
        pendingReload = null;
        showDisabled(label, !!self && self.pubkey === pubkey);
      } else {
        pendingReload = null;
        showError(label, e as NetError);
      }
    } finally {
      setLoading(false);
    }
  }

  interface VfsEntry {
    type?: string;
    title?: string;
    name?: string;
    path?: string;
    body?: unknown;
    file?: string;
  }

  async function loadLocal(url: string, vfsPath: string): Promise<void> {
    let entry: VfsEntry | null = null;
    try {
      entry = ((await resolveAlias(vfsPath)) ?? (await vfsStat(vfsPath))) as VfsEntry | null;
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
      setLabel(entry.title || entry.name || null);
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

  async function resolveLocalHome(folderPath: string): Promise<VfsEntry | null> {
    let entries: VfsEntry[] = [];
    try {
      entries = (await vfsList(folderPath)) as VfsEntry[];
    } catch {
      return null;
    }
    const pages = entries.filter((e) => e.type === "webpage" || e.type === "note");
    const idx = pages.find((e) => /^index(\.\w+)?$/i.test(e.name || ""));
    const pick = idx || pages[0];
    if (!pick || !pick.path) return null;
    try {
      return (await vfsStat(pick.path)) as VfsEntry;
    } catch {
      return null;
    }
  }

  async function fetchText(fileUrl: string): Promise<string | null> {
    try {
      const res = await fetch(fileUrl);
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.text();
    } catch {
      return null;
    }
  }

  function showNotFound(url: string): void {
    setLabel("Not found");
    setSrcdoc(messageDoc("Not found", `<code>${escapeHtml(url)}</code> could not be loaded.`));
  }
  function showServerOffline(host: string): void {
    setLabel("Server offline");
    setSrcdoc(
      messageDoc(
        "Server offline",
        `No server named <code>${escapeHtml(host)}</code> is online right now. It may be offline, or you may still be connecting.`,
      ),
    );
  }
  function showUnsupported(url: string): void {
    setLabel("Surf");
    setSrcdoc(
      messageDoc(
        "Closed-loop web",
        `Surf only browses the in-world web. <code>${escapeHtml(url)}</code> points outside it.`,
      ),
    );
  }
  function showError(host: string, e: NetError): void {
    setLabel("Error");
    setSrcdoc(
      messageDoc(
        "Couldn’t load page",
        `<code>${escapeHtml(host)}</code> returned <code>${escapeHtml(e?.code || "an error")}</code>.`,
      ),
    );
  }
  function showConnecting(label: string): void {
    setLabel("Connecting…");
    setSrcdoc(
      messageDoc(
        "Connecting…",
        `Joining the network — <code>${escapeHtml(label)}</code> will load automatically once you're connected.`,
      ),
    );
  }
  function showOffline(): void {
    setLabel("Offline");
    setSrcdoc(messageDoc("You're offline", "Connect to the network to browse the in-world web."));
  }
  function showDisabled(label: string, isSelf: boolean): void {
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

  function setBlank(): void {
    setSrcdoc(blankDoc());
    urlInput.value("");
    setLabel(null);
    current = null;
    activeValue = null;
    updateNavButtons();
  }

  // ── Navigation / history ────────────────────────────────────────────

  function normalizeInput(url: string): string {
    if (url.startsWith("/")) return vfsToFileUrl(url);
    if (!hasScheme(url))
      return "surf://" + url.replace(/^\/+/, "") + (url.includes("/") ? "" : "/");
    return url;
  }

  async function navigate(url: string): Promise<void> {
    url = normalizeInput(url);
    if (current && current.url !== url) {
      back.push(current);
      forward.length = 0;
    }
    current = { url };
    updateNavButtons();
    await load(url);
  }

  async function goBack(): Promise<void> {
    if (back.length === 0) return;
    if (current) forward.push(current);
    current = back.pop()!;
    updateNavButtons();
    await load(current.url);
  }
  async function goForward(): Promise<void> {
    if (forward.length === 0) return;
    if (current) back.push(current);
    current = forward.pop()!;
    updateNavButtons();
    await load(current.url);
  }

  function submit(): void {
    const value = urlInput.getValue().trim();
    if (!value) return;
    void navigate(value);
  }

  // Highlight the matching sidebar item for the current URL. (Like the
  // classic, a null selection is not cleared until the next rebuild.)
  function syncSidebarSelection(url: string): void {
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
    if (activeValue && railEl) setSidebarValue(railEl, activeValue);
  }

  // ── Frame ───────────────────────────────────────────────────────────

  const frame = new Widget("iframe")
    .attr("referrerpolicy", "no-referrer")
    .attr("sandbox", "")
    .grow()
    .wFull()
    .minH(0)
    .noBorder()
    .bg("var(--bg-window)");
  frame.hostEl((el) => {
    frameEl = el;
  });

  // Clear the loading indicator when the iframe's new srcdoc has been parsed.
  // Link/form interception is wired separately via wireFrame below.
  frame.on("load", () => {
    setLoading(false);
    if (pendingLoad) pendingLoad = false;
  });

  // POST sends the fields in the request body and re-renders the same page in
  // place — the URL never changes and carries no data, so a reload is a plain
  // GET (no body) that can't repeat the mutation. The script reads the body
  // via Req.post("…").
  async function submitPost(fields: Record<string, string>): Promise<void> {
    if (!current || !current.pubkey) return;
    let path = "/";
    try {
      path = new URL(current.url).pathname || "/";
    } catch {
      /* keep "/" */
    }
    setLoading(true);
    try {
      const page = (await fetchPost(current.pubkey, path, fields)) as PageResult | null;
      if (page && typeof page.hostname === "string") {
        current.hostname = page.hostname;
        paintUrlBar();
      }
      renderMarkdown(
        typeof page?.body === "string" ? page.body : "",
        isHtmlPath(page?.path || path),
      );
    } catch (e) {
      const code = (e as NetError)?.code || "";
      const label = current?.hostname || path;
      if (code === "EDISABLED") {
        const self = servers().find((s) => s.isSelf);
        showDisabled(label, !!self && self.pubkey === current.pubkey);
      } else {
        showError(label, e as NetError);
      }
    } finally {
      setLoading(false);
    }
  }

  function onLinkClick(href: string): void {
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
    void navigate(resolved);
  }

  // Route in-page navigation through Surf: links go through the navigator,
  // POST forms POST to the same peer, GET forms reload with a query string.
  wireFrame(frameEl, {
    onLink: onLinkClick,
    onPost: (fields: Record<string, string>) => void submitPost(fields),
    onGet: (fields: Record<string, string>) => {
      // GET form: re-load the current page with the fields as the query string
      // (a safe, bookmarkable read — script sees them via Req.query("…")).
      if (!current || !current.url) return;
      let u: URL;
      try {
        u = new URL(current.url);
      } catch {
        return;
      }
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(fields)) params.set(k, v);
      u.search = params.toString();
      void navigate(u.href);
    },
  });

  // ── Toolbar ─────────────────────────────────────────────────────────

  // The classic .browser-nav font rules ride along for parity (the glyphs
  // themselves are svg masks, so they mostly size the button line box).
  const navBtn = (icon: string, tip: string) =>
    new ToolButton()
      .attr("icon", "")
      .font('"Geist Mono", monospace')
      .size(16)
      .lineHeight(1)
      .tooltip(tip)
      .child(new Icon(icon));

  const backBtn = navBtn("arrow-left", "Back")
    .attr("act", "back")
    .attr("aria-label", "Back")
    .bindAttr(
      "disabled",
      computed(() => (canBack.get() ? null : "")),
    )
    .onClick(() => void goBack());
  const forwardBtn = navBtn("arrow-right", "Forward")
    .attr("act", "forward")
    .attr("aria-label", "Forward")
    .bindAttr(
      "disabled",
      computed(() => (canForward.get() ? null : "")),
    )
    .onClick(() => void goForward());
  const reloadBtn = navBtn("reload", "Reload")
    .attr("act", "reload")
    .onClick(() => {
      if (current) void load(current.url);
    });
  const goBtn = navBtn("enter-key", "Go")
    .attr("act", "go")
    .onClick(() => submit());

  const urlForm = new Widget("form")
    .grow()
    .flexRow()
    .items("stretch")
    .m(0)
    .child(urlInput)
    .on("submit", (e) => {
      e.preventDefault();
      submit();
    });

  const throbber = new Box()
    .cls("surf-throbber")
    .inlineFlex()
    .justify("center")
    .flexNone()
    .padX(10)
    .color(accent(0.85))
    .bg(accent(0.1))
    .borderLeft(accent(0.4))
    .borderBottom(accent(0.3))
    .boxBorder()
    .rootCss(THROBBER_CSS)
    .bindClass(
      "is-loading",
      computed(() => loading.get()),
    )
    .child(new Icon("globe").w(18).h(18));
  throbber.own(effect(() => throbber.tooltip(loading.get() ? "Loading…" : "Idle")));

  const topbar = new Box()
    .flexRow()
    .items("stretch")
    .flexNone()
    .child(
      new Toolbar()
        .grow()
        .flexWrap("nowrap")
        .minW(0)
        .child(backBtn)
        .child(forwardBtn)
        .child(reloadBtn)
        .child(urlForm)
        .child(goBtn),
    )
    .child(throbber);

  // ── Assembly ────────────────────────────────────────────────────────

  const statusText = new Label().bindText(
    computed(() => {
      const n = serverCount.get();
      return `${n} server${n === 1 ? "" : "s"}`;
    }),
  );
  const status = new StatusBar()
    .cls("cb-selectable")
    .tabularNums()
    .flexNone()
    .child(toggleBtn)
    .child(statusText);

  const main = new Box().grow().minW(0).flexCol().child(topbar).child(frame);
  const content = new Box()
    .grow()
    .minH(0)
    .flexRow()
    .items("stretch")
    .child(railWrap)
    .child(splitter)
    .child(main);

  const root = new Window(cx.chrome).fill().minW(320).minH(220).child(content).child(status);

  // Live sidebar/server updates + connectivity retries, self-cleaning once
  // this window leaves the DOM (Surf is multi-instance — sibling windows
  // keep their own subscriptions).
  root.hostEl((el) => {
    subscribeWhileConnected(el, onServersChanged, () => serversTick.set(serversTick.get() + 1));
    // Auto-retry a pending load when the web becomes reachable (room joined
    // or a peer appeared).
    subscribeWhileConnected(el, onReady, () => {
      if (pendingReload) void load(pendingReload);
    });
    // A cancelled/failed dial turns a pending "Connecting…" into a real
    // offline error; coming online retries the pending load.
    subscribeWhileConnected(
      el,
      (fn) => networkState.on(fn),
      (next: string, prev: string | undefined) => {
        if (prev === undefined) return;
        if (next === "online" && pendingReload) void load(pendingReload);
        else if (next === "offline" && pendingReload) {
          pendingReload = null;
          showOffline();
        }
      },
    );
  });

  updateNavButtons();
  setBlank();

  return {
    root,
    navigate,
    goBack,
    goForward,
    reload: () => (current ? load(current.url) : Promise.resolve()),
    currentUrl: () => current?.url || null,
    raise: () => cx.chrome.activate(),
  };
}

export function buildSurfView(chrome: WindowChrome): SurfView {
  return mountView(chrome, surfView);
}

function blankDoc(): string {
  return messageDoc(
    "The in-world web",
    "Pick a server from the sidebar to visit it, type a computer name in the address bar, or open your own site under <b>My Site</b>.",
  );
}

function messageDoc(heading: string, html: string): string {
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
