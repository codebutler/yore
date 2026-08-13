// Surf view (sdk/gui toolkit, DOM-free) — a browser for the in-world web.
// Closed-loop: there is no real internet here. The URL bar accepts:
//   - yore://<host>/<path>   → a page served by a peer's web server
//                              (js/net-web). The host runs any `<?wren ?>`
//                              blocks before sending, so we only ever receive
//                              rendered output — markdown, or raw HTML for
//                              .html pages — never script source.
//   - file:///Home/…         → a local page (your own site, or any webpage
//                              record). Script blocks run locally so you
//                              see your hit counter tick while editing.
//   - a bare name            → treated as yore://<name>/
// A `/path` typed in the bar is normalized to file:// for display.
//
// The sidebar lists your own site plus every server discovered on the
// network (live). Authoring lives in a separate editor app — Surf is the
// read side. Multi-instance: every launch is a fresh window with its own
// history + sidebar (index.ts). The iframe's src/srcdoc/sandbox juggling is
// the toolkit's ContentFrame widget (below, SRCDOC_SANDBOX/ASSET_SANDBOX);
// its genuine DOM-owning link/form interception is wired off ContentFrame's
// `.hostEl()` escape hatch into the tiny typed driver iframe-driver.ts (the
// third-party contentDocument access a DOM-free view can't do itself). The
// sidebar selection and the live-subscription cleanup are plain toolkit/
// reactive seams (a Signal + onCleanup) — no DOM needed for either. The data
// model (URL helpers, history stack, VFS/net-web page loading) lives in
// store.ts — this file is UI only: widget construction, mapping store
// results to show* render calls, and iframe/urlbar/title writes.

import {
  Window,
  Box,
  Label,
  Input,
  StatusBar,
  StatusToggle,
  SplitView,
  Toolbar,
  ToolButton,
  NavGroup,
  ContentFrame,
  WebView,
  Span,
  Form,
  Sidebar,
  Throbber,
  EmptyState,
  type SidebarGroup,
  type SidebarItemSpec,
  signal,
  computed,
  effect,
  bindWidget,
  accent,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../sdk/gui/view.ts";
import { isMobile } from "../../mobile.ts";
import { storage } from "../../app-state.ts";
import { escapeHtml, wrapPageDoc } from "../../markdown.ts";
import { getServers, onServersChanged, onReady } from "../../net-web/index.ts";
import { networkState } from "../../network/index.ts";
import { createGeckoEngine } from "../../gecko/index.ts";
import type { ReverseUrl } from "../../gecko/url.ts";
import type { LocationChangeKind } from "../../gecko/poller.ts";
import {
  buildGetFormUrl,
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
  aboutFlagsDoc,
  isAboutFlags,
  aboutFlagsAction,
  isGeckoEnabled,
  setGeckoEnabled,
  type ServerInfo,
  type NetError,
} from "./store.ts";
import { wireFrameNav, setFrameDisplay } from "./iframe-driver.ts";

// srcdoc content gets allow-same-origin (but NOT allow-scripts) so the page
// can't run JS yet we can still read its DOM to intercept in-page link
// clicks and route them through our own navigation.
const SRCDOC_SANDBOX = "allow-same-origin allow-forms";
const ASSET_SANDBOX = "";

// Sidebar visibility persists across windows (Surf is multi-instance, so this
// is global rather than per-window). The drag width persists via the splitter's
// own `persistKey`.
const SIDEBAR_SHOWN_KEY = "yore.surf.sidebarShown";

export interface SurfView {
  navigate(url: string): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): Promise<void>;
  currentUrl(): string | null;
  raise(): void;
  dispose(): void;
}

function surfView(
  cx: ViewCx,
  hooks: { openWindow?: (url: string) => void } = {},
): {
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
  // A yore:// url awaiting connectivity — re-loaded automatically when the
  // web becomes reachable (see the onReady / networkState subscriptions).
  let pendingReload: string | null = null;
  let editing = false;
  // Sidebar selection: <pubkey>. A Signal (not a plain var) so it can be both
  // the Sidebar widget's `current` binding (its own effect keeps the live
  // yore-sidebar's `.value` in sync — no imperative DOM setter needed) and the
  // thing navigate() writes to.
  const activeValue = signal<string | null>(null);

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
  // Bare Input + the base sheet's .yore-input-flat face — exactly the classic
  // control. The classic sheet ALSO declared Geist Mono 13px on .browser-url,
  // but that rule was dead (base.css `input[type="text"]`, 0-1-1, beats the
  // class) — the input really painted the base 14px VT323 face, so the port
  // adds only the flex sizing.
  const urlInput = new Input({ bare: true })
    .cls("yore-input-flat")
    .grow()
    .attr("spellcheck", "false")
    .attr("autocomplete", "off")
    .placeholder("Enter a server name or yore:// address");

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

  // Surface mode: chrome/status pages stay on the iframe; content can swap
  // to the Gecko WebView when yore.surf.gecko is on (#875).
  const useEngine = signal(false);

  function setSrc(url: string): void {
    useEngine.set(false);
    frame.sandbox(ASSET_SANDBOX).src(url);
  }
  function setSrcdoc(html: string): void {
    useEngine.set(false);
    frame.sandbox(SRCDOC_SANDBOX).srcdoc(html);
  }

  // Render a page body into the frame. `isHtml` pages (.html) skip the
  // Markdown pass — the body is already HTML; the chrome wrapper still applies.
  function renderMarkdown(text: string, isHtml = false): void {
    setSrcdoc(wrapPageDoc(text, { html: isHtml }));
  }

  function showAboutFlags(): void {
    const action = aboutFlagsAction(history.current()?.url || "about:flags");
    if (action === "enable") setGeckoEnabled(true);
    else if (action === "disable") setGeckoEnabled(false);
    setLabel("about:flags");
    setSrcdoc(aboutFlagsDoc(isGeckoEnabled()));
    // Normalize the bar to the bare about:flags URL after a toggle.
    history.patchCurrent({ url: "about:flags" });
    paintUrlBar();
  }

  function recordEngineLocation(info: ReverseUrl, kind: LocationChangeKind): void {
    if (kind === "same") return;
    if (info.kind === "unknown") return;
    const url = info.url;
    if (kind === "seed" || kind === "redirect") {
      if (info.kind === "yore") {
        history.patchCurrent({
          url,
          pubkey: info.pubkey,
          hostname: info.hostname,
          path: info.path,
        });
      } else {
        history.patchCurrent({ url, pubkey: null, hostname: null, path: null });
      }
      paintUrlBar();
      return;
    }
    // Already synced (e.g. Surf Back popped the stack, then engine.back fired).
    const cur = history.current();
    if (cur && (cur.url === url || displayUrl(cur) === url)) {
      paintUrlBar();
      return;
    }
    // in-page navigation — append history without re-loading the engine
    history.navigate(url);
    if (info.kind === "yore") {
      history.patchCurrent({
        pubkey: info.pubkey,
        hostname: info.hostname,
        path: info.path,
      });
    }
    updateNavButtons();
    paintUrlBar();
    syncSidebarSelection(url);
  }

  async function loadInEngine(url: string, pubkey?: string | null): Promise<void> {
    useEngine.set(true);
    // Unpark + hide the iframe SYNCHRONOUSLY. The useEngine effect also does
    // this, but it runs after a microtask — if we boot the engine while still
    // display:none, EnsureBrowser latches a tiny viewport (e.g. 589×295) and
    // the page background never fills the content area.
    engineView.unpark();
    if (frameHost) setFrameDisplay(frameHost, "none");
    setLoading(true);
    try {
      // Two rAFs: let flex/absolute layout assign the real content-box size
      // before Gecko reads canvas.clientWidth/Height at boot.
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      await engineView.load({ url, pubkey: pubkey ?? null });
    } catch {
      // engineView reports status/overlay; keep the surface visible
    }
    setLoading(false);
    pendingLoad = false;
  }

  // ── Sidebar (server discovery) ──────────────────────────────────────

  function makeItem(value: string, label: string): SidebarItemSpec {
    return {
      id: value,
      label: new Span(label).ellipsis().maxW("100%"),
      // Server rows stack name-over-host (classic flex-direction override on
      // the light-DOM host element).
      style: (w) => void w.flexCol().items("start").gap(0),
    };
  }

  // Rebuilds on server changes only; the current selection is a shared Signal
  // (`activeValue`, updated by navigate()/syncSidebarSelection) so a rebuild
  // never loses the active highlight — Sidebar's own internal effect keeps
  // the live yore-sidebar's `.value` painted from it.
  const rail = bindWidget(() => {
    serversTick.get();

    const all = servers();
    const me = all.find((s) => s.isSelf);
    const peers = all.filter((s) => !s.isSelf).sort((a, b) => a.hostname.localeCompare(b.hostname));

    const groups: SidebarGroup[] = [];
    if (me) groups.push({ header: "My Site", items: [makeItem(me.pubkey, me.hostname)] });
    groups.push({
      header: "Servers",
      items: peers.map((s) => makeItem(s.pubkey, s.hostname)),
      extra:
        peers.length === 0
          ? // Byte-identical structural swap onto the shared EmptyState widget:
            // its default inline (`osStyle`) recipe uses different padding/size/
            // align than this hint needed, so the differing properties are
            // overridden back to the original values (see retrofit ledger).
            new EmptyState("No servers found.")
              .padY(4)
              .padX(12)
              .size(12)
              .color(fg(0.5))
              .align("left")
          : undefined,
    });

    return new Sidebar(groups, activeValue, {
      onChange: (value) => void navigate("yore://" + value + "/"),
    })
      .wFull()
      .h("100%");
  });
  // The bindWidget wrapper is the flex item the splitter resizes (classic:
  // flex 0 0 168px on the rail itself). yore-sidebar fills it.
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

    if (isAboutFlags(url)) {
      showAboutFlags();
      setLoading(false);
      pendingLoad = false;
      return;
    }

    const gecko = isGeckoEnabled();

    if (isSurf(url)) {
      await loadSurf(url, gecko);
      return;
    }
    if (isHttp(url)) {
      if (gecko) {
        await loadInEngine(url);
        return;
      }
      showUnsupported(url);
      setLoading(false);
      return;
    }
    const vfsPath = fileUrlToVfs(url);
    if (vfsPath) {
      if (gecko) {
        await loadInEngine(url);
        return;
      }
      await loadLocal(url, vfsPath);
      return;
    }
    // Bare token with some other scheme we don't handle.
    showUnsupported(url);
    setLoading(false);
  }

  async function loadSurf(url: string, gecko = false): Promise<void> {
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

    // Flag-on: the engine fetches the page itself over the net-web gateway
    // (real HTTP origin — links/forms/cookies work natively). Chrome pages
    // above already returned via the iframe path.
    if (gecko) {
      pendingReload = null;
      await loadInEngine(resolved.canonicalUrl, resolved.pubkey);
      return;
    }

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
    const hint = isGeckoEnabled()
      ? ""
      : ` For experimental real-internet browsing, see <a href="about:flags"><code>about:flags</code></a>.`;
    setSrcdoc(
      messageDoc(
        "Closed-loop web",
        `Surf only browses the in-world web. <code>${escapeHtml(url)}</code> points outside it.${hint}`,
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
        `Joining YoreNet — <code>${escapeHtml(label)}</code> will load automatically once you're connected.`,
      ),
    );
  }
  function showOffline(): void {
    setLabel("Offline");
    setSrcdoc(messageDoc("You're offline", "Connect to YoreNet to browse the peer web."));
  }
  function showDisabled(label: string, isSelf: boolean): void {
    setLabel("Not sharing");
    setSrcdoc(
      messageDoc(
        "Not sharing",
        isSelf
          ? "Your web site isn't being served. Turn on <b>Serving</b> in Settings → YoreNet → Web Site."
          : `<code>${escapeHtml(label)}</code> isn't sharing a web site right now.`,
      ),
    );
  }

  function setBlank(): void {
    setSrcdoc(blankDoc());
    urlInput.value("");
    setLabel(null);
    history.clear();
    activeValue.set(null);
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
    // Flag-on: prefer the engine's own session history (scroll/POST state).
    // Keep Surf's stack in sync so the URL bar / canBack stay coherent; the
    // location poller ignores a no-op when current already matches.
    if (useEngine.get() && isGeckoEnabled()) {
      const next = history.goBack();
      updateNavButtons();
      paintUrlBar();
      await engineView.back();
      if (!next) return;
      return;
    }
    const next = history.goBack();
    if (!next) return;
    updateNavButtons();
    await load(next.url);
  }
  async function goForward(): Promise<void> {
    if (useEngine.get() && isGeckoEnabled()) {
      const next = history.goForward();
      updateNavButtons();
      paintUrlBar();
      await engineView.forward();
      if (!next) return;
      return;
    }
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
  // classic, a null selection is not cleared until the next resolved host.)
  function syncSidebarSelection(url: string): void {
    const host = resolveSurfHost(url);
    if (host) activeValue.set(host);
  }

  // ── Frame ───────────────────────────────────────────────────────────

  const frame = new ContentFrame()
    .attr("referrerpolicy", "no-referrer")
    .sandbox(ASSET_SANDBOX)
    .absolute()
    .inset(0)
    .wFull()
    .noBorder()
    .bg("var(--bg-window)");
  // Route in-page navigation through Surf: links go through the navigator,
  // POST forms POST to the same peer, GET forms reload with a query string.
  // onLinkClick/submitPost are function declarations (hoisted), so this can
  // wire before their definitions below.
  let frameHost: unknown = null;
  frame.hostEl((el) => {
    frameHost = el;
    wireFrameNav(el, {
      onLink: onLinkClick,
      onPost: (fields: Record<string, string>) => void submitPost(fields),
      onGet: (fields: Record<string, string>) => {
        const current = history.current();
        if (!current || !current.url) return;
        const href = buildGetFormUrl(current.url, fields);
        if (href) void navigate(href);
      },
    });
  });

  // Clear the loading indicator when the iframe's new srcdoc has been parsed.
  frame.on("load", () => {
    setLoading(false);
    if (pendingLoad) pendingLoad = false;
  });

  // Gecko engine surface (#875). Injected factory keeps sdk/ free of js/ imports.
  // Absolute-fill pageSurface (same as the iframe) so the canvas isn't sized
  // to an intrinsic stub height. Starts parked; loadInEngine unparks.
  const engineView = new WebView(createGeckoEngine)
    .absolute()
    .inset(0)
    .onStatus((msg) => {
      // Boot/load chatter in the titlebar; "Done" leaves the label to onTitle
      // (document title) or the hostname from history — don't stick on Loading.
      if (msg && msg !== "Done") setLabel(msg);
      else if (msg === "Done") {
        const cur = history.current();
        setLabel(cur?.hostname || cur?.url || "Surf");
      }
    })
    .onLocation((info, kind) => {
      recordEngineLocation(info as ReverseUrl, kind as LocationChangeKind);
    })
    .onTitle((title) => {
      if (title) setLabel(title);
    })
    .onNewWindow((url) => hooks.openWindow?.(url))
    .sheetParent(cx.chrome.host)
    .park();

  const pageSurface = new Box().grow().minH(0).minW(0).relative().child(frame).child(engineView);
  pageSurface.own(
    effect(() => {
      const eng = useEngine.get();
      if (frameHost) setFrameDisplay(frameHost, eng ? "none" : "");
      if (eng) engineView.unpark();
      else engineView.park();
    }),
  );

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
    if (isHttp(href) && !isGeckoEnabled()) {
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

  // ── Toolbar ─────────────────────────────────────────────────────────

  // Standard icon tool buttons (the shared .yore-toolbar-btn--icon face).
  const navBtn = (icon: string, tip: string) => new ToolButton().icon(icon).tooltip(tip);

  const navGroup = new NavGroup({
    variant: "icon",
    back: { tooltip: "Back", enabled: canBack, onClick: () => void goBack() },
    forward: { tooltip: "Forward", enabled: canForward, onClick: () => void goForward() },
  });
  const reloadBtn = navBtn("reload", "Reload")
    .attr("act", "reload")
    .onClick(() => {
      if (useEngine.get() && isGeckoEnabled()) {
        void engineView.reload();
        return;
      }
      const current = history.current();
      if (current) void load(current.url);
    });
  const goBtn = navBtn("enter-key", "Go")
    .attr("act", "go")
    .onClick(() => submit());

  const urlForm = new Form()
    .grow()
    .flexRow()
    .items("stretch")
    .m(0)
    .child(urlInput)
    .on("submit", (e) => {
      e.preventDefault();
      submit();
    });

  const throbber = new Throbber("globe")
    .flexNone()
    .padX(10)
    .color(accent(0.85))
    .bg(accent(0.1))
    .borderLeft(accent(0.4))
    .borderBottom(accent(0.3))
    .boxBorder()
    .bindLoading(computed(() => loading.get()));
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
        .child(navGroup)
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
    .cls("yore-selectable")
    .tabularNums()
    .flexNone()
    .child(toggleBtn)
    .child(statusText);

  const main = new Box().grow().minW(0).flexCol().child(topbar).child(pageSurface);
  const content = new SplitView(railWrap, main, {
    persistKey: "surf.sidebar.w",
    min: 120,
    max: 360,
  })
    .grow()
    .minH(0)
    .bindShowA(sidebarShown);

  const root = new Window(cx.chrome).fill().minW(320).minH(220).child(content).child(status);

  // Live sidebar/server updates + connectivity retries. Surf is multi-instance
  // (each window has its own subscriptions), so cleanup rides the view's own
  // ownership root (mountView's `dispose`, called from index.ts's onQuit) —
  // no DOM "still connected" check needed.
  onCleanup(onServersChanged(() => serversTick.set(serversTick.get() + 1)));
  // Auto-retry a pending load when the web becomes reachable (room joined or
  // a peer appeared).
  onCleanup(
    onReady(() => {
      if (pendingReload) void load(pendingReload);
    }),
  );
  // A cancelled/failed dial turns a pending "Connecting…" into a real offline
  // error; coming online retries the pending load.
  onCleanup(
    networkState.on((next: string, prev: string | undefined) => {
      if (prev === undefined) return;
      if (next === "online" && pendingReload) void load(pendingReload);
      else if (next === "offline" && pendingReload) {
        pendingReload = null;
        showOffline();
      }
    }),
  );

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

export function buildSurfView(
  chrome: WindowChrome,
  hooks: { openWindow?: (url: string) => void } = {},
): SurfView {
  return mountView(chrome, (cx) => surfView(cx, hooks));
}
