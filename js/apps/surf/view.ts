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
// The data model (URL helpers, history stack, VFS/net-web page loading)
// lives in store.ts — this file is UI only: widget construction, mapping
// store results to show* render calls, and iframe/urlbar/title writes.

import {
  Window,
  Box,
  Label,
  Icon,
  Input,
  StatusBar,
  StatusToggle,
  SplitView,
  Toolbar,
  ToolButton,
  ContentFrame,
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
import { escapeHtml, wrapPageDoc } from "../../markdown.js";
import { getServers, onServersChanged, onReady } from "../../net-web/index.js";
import { networkState } from "../../network/index.js";
import {
  fileUrlToVfs,
  isSurf,
  isHttp,
  normalizeInput,
  displayUrl,
  createHistory,
  resolveSurfHost,
  loadLocalPage,
  resolveSurfUrl,
  fetchSurfPage,
  submitSurfPost,
  blankDoc,
  messageDoc,
  type ServerInfo,
  type NetError,
} from "./store.ts";
import { wireFrame, setSidebarValue, subscribeWhileConnected } from "./dom-host.js";

// srcdoc content gets allow-same-origin (but NOT allow-scripts) so the page
// can't run JS yet we can still read its DOM to intercept in-page link
// clicks and route them through our own navigation.
const SRCDOC_SANDBOX = "allow-same-origin allow-forms";
const ASSET_SANDBOX = "";

// Sidebar visibility persists across windows (Surf is multi-instance, so this
// is global rather than per-window). The drag width persists via the splitter's
// own `persistKey`.
const SIDEBAR_SHOWN_KEY = "cb.surf.sidebarShown";

// The classic per-app rules inline styles can't express: the throbber's
// spin keyframes and hover-driven animation.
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
  const history = createHistory();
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
    if (!editing) urlInput.value(displayUrl(history.current()));
  }
  urlInput.on("focus", () => {
    editing = true;
    urlInput.value(history.current()?.url || "");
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
    canBack.set(history.canBack());
    canForward.set(history.canForward());
  }

  function setSrc(url: string): void {
    frame.sandbox(ASSET_SANDBOX).src(url);
  }
  function setSrcdoc(html: string): void {
    frame.sandbox(SRCDOC_SANDBOX).srcdoc(html);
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
  const railWrap = rail.flexNone().w(168).minW(0);

  // Statusbar count of discovered servers (peers, excluding your own site),
  // mirroring the sidebar's "Servers" section.
  const serverCount = computed(() => {
    serversTick.get();
    return servers().filter((s) => !s.isSelf).length;
  });

  const toggleBtn = new StatusToggle(sidebarShown, {
    icon: "sidebar",
    tipOn: "Hide sidebar",
    tipOff: "Show sidebar",
  }).mR(6);
  toggleBtn.own(effect(() => storage.set(SIDEBAR_SHOWN_KEY, sidebarShown.get() ? "1" : "0")));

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
    const resolved = resolveSurfUrl(url);
    if (resolved.kind === "not-found") {
      showNotFound(url);
      setLoading(false);
      return;
    }
    if (resolved.kind === "connecting") {
      pendingReload = resolved.pendingReload;
      showConnecting(resolved.label);
      setLoading(false);
      return;
    }
    if (resolved.kind === "offline") {
      pendingReload = null;
      showServerOffline(resolved.label);
      setLoading(false);
      return;
    }

    // Canonicalize the bar to the pubkey address; carry the hostname so the
    // blurred bar + titlebar can show the friendly name.
    history.patchCurrent({
      url: resolved.canonicalUrl,
      pubkey: resolved.pubkey,
      path: resolved.pathWithQuery,
      hostname: resolved.hostname,
    });
    paintUrlBar();
    setLabel(history.current()?.hostname || resolved.authority);

    const outcome = await fetchSurfPage(resolved.pubkey, resolved.path, resolved.query);
    if (outcome.kind === "success") {
      pendingReload = null;
      if (outcome.hostname != null) {
        // server tells us its hostname
        history.patchCurrent({ hostname: outcome.hostname });
        paintUrlBar();
      }
      setLabel(history.current()?.hostname || resolved.authority);
      renderMarkdown(outcome.html, outcome.isHtml);
    } else {
      const label = history.current()?.hostname || resolved.authority;
      if (outcome.code === "EOFFLINE" || outcome.code === "ESEND") {
        // Room still joining → Connecting + retry when ready.
        pendingReload = url;
        showConnecting(label);
      } else if (outcome.code === "EDISABLED") {
        pendingReload = null;
        showDisabled(label, outcome.isSelf);
      } else {
        pendingReload = null;
        showError(label, { code: outcome.code });
      }
    }
    setLoading(false);
  }

  async function loadLocal(url: string, vfsPath: string): Promise<void> {
    const result = await loadLocalPage(url, vfsPath, setLabel);
    if (result.kind === "not-found") {
      showNotFound(url);
    } else if (result.kind === "markdown") {
      renderMarkdown(result.text, result.isHtml);
    } else {
      setSrc(result.url);
    }
    setLoading(false);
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
    history.clear();
    activeValue = null;
    updateNavButtons();
  }

  // ── Navigation / history ────────────────────────────────────────────

  async function navigate(url: string): Promise<void> {
    url = normalizeInput(url);
    history.navigate(url);
    updateNavButtons();
    await load(url);
  }

  async function goBack(): Promise<void> {
    const next = history.goBack();
    if (!next) return;
    updateNavButtons();
    await load(next.url);
  }
  async function goForward(): Promise<void> {
    const next = history.goForward();
    if (!next) return;
    updateNavButtons();
    await load(next.url);
  }

  function submit(): void {
    const value = urlInput.getValue().trim();
    if (!value) return;
    void navigate(value);
  }

  // Highlight the matching sidebar item for the current URL. (Like the
  // classic, a null selection is not cleared until the next rebuild.)
  function syncSidebarSelection(url: string): void {
    activeValue = resolveSurfHost(url);
    if (activeValue && railEl) setSidebarValue(railEl, activeValue);
  }

  // ── Frame ───────────────────────────────────────────────────────────

  const frame = new ContentFrame()
    .attr("referrerpolicy", "no-referrer")
    .sandbox(ASSET_SANDBOX)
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
    const current = history.current();
    if (!current || !current.pubkey) return;
    let path = "/";
    try {
      path = new URL(current.url).pathname || "/";
    } catch {
      /* keep "/" */
    }
    setLoading(true);
    const outcome = await submitSurfPost(current.pubkey, path, fields);
    if (outcome.kind === "success") {
      if (outcome.hostname != null) {
        history.patchCurrent({ hostname: outcome.hostname });
        paintUrlBar();
      }
      renderMarkdown(outcome.html, outcome.isHtml);
    } else {
      const label = history.current()?.hostname || path;
      if (outcome.code === "EDISABLED") {
        showDisabled(label, outcome.isSelf);
      } else {
        showError(label, { code: outcome.code });
      }
    }
    setLoading(false);
  }

  function onLinkClick(href: string): void {
    if (isHttp(href)) {
      showUnsupported(href);
      return;
    }
    let resolved = href;
    try {
      resolved = new URL(href, history.current()?.url || "").href;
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
      const current = history.current();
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
      const current = history.current();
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
  const content = new SplitView(railWrap, main, {
    persistKey: "surf.sidebar.w",
    min: 120,
    max: 360,
  })
    .grow()
    .minH(0)
    .bindShowA(sidebarShown);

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
    reload: () => {
      const current = history.current();
      return current ? load(current.url) : Promise.resolve();
    },
    currentUrl: () => history.current()?.url || null,
    raise: () => cx.chrome.activate(),
  };
}

export function buildSurfView(chrome: WindowChrome): SurfView {
  return mountView(chrome, surfView);
}
