// Surf view (sdk/gui toolkit, DOM-free) — a browser for the in-world web.
// Closed-loop: there is no real internet here. The URL bar accepts:
//   - yore://<host>/<path>   → a page served by a peer's web server
//                              (sdk/system/web/internal). The host runs any `<?wren ?>`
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
// the retained WebView widget (below, SRCDOC_SANDBOX/ASSET_SANDBOX); its
// renderer-private capability owns third-party link/form interception. The
// sidebar selection and the live-subscription cleanup are plain toolkit/
// reactive seams (a Signal + onCleanup) — no DOM needed for either. The data
// model (URL helpers, history stack, VFS/net-web page loading) lives in
// store.ts — this file is UI only: widget construction, mapping store
// results to show* render calls, and iframe/urlbar/title writes.

import { dbg as geckoDebug } from "../../sdk/lib/gecko/chrome.ts";
import {
  Box,
  Label,
  Input,
  StatusBar,
  StatusToggle,
  SplitView,
  Toolbar,
  ToolButton,
  NavGroup,
  WebView,
  EngineSurface,
  Span,
  Form,
  Sidebar,
  Throbber,
  EmptyState,
  type SidebarGroup,
  type SidebarItemSpec,
  bindWidget,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  percent,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { createGeckoController } from "../../sdk/lib/gecko/controller.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import {
  prepareWebDocument,
  resolveWebUrl,
  WEB_DOCUMENT_SANDBOX,
} from "../../sdk/lib/web-document.ts";
import { escapeHtml, wrapPageDoc } from "../../sdk/lib/markdown.ts";
import { getServers, onServersChanged, onReady } from "../../sdk/system/web.ts";
import { networkState } from "../../sdk/system/yorenet.ts";
import type { ReverseUrl } from "../../sdk/lib/gecko/url.ts";
import type { LocationChangeKind } from "../../sdk/lib/gecko/poller.ts";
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

// srcdoc content gets allow-same-origin (but NOT allow-scripts) so the page
// can't run JS yet we can still read its DOM to intercept in-page link
// clicks and route them through our own navigation.
const SRCDOC_SANDBOX = WEB_DOCUMENT_SANDBOX;
const ASSET_SANDBOX = "";

// Sidebar visibility and drag width both persist on the splitter's own
// `persistKey`, so they are global across Surf's windows (it is multi-
// instance). This pre-widget key is read once to carry an existing
// preference over.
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
  // No stored preference: shown on desktop, hidden on mobile. The 168px rail
  // crowds out the address bar on a phone; the toggle reveals it. The split
  // restores a stored preference over this (see bindShowA below).
  const sidebarShown = signal(!isMobile());

  const servers = (): ServerInfo[] => getServers() as ServerInfo[];

  // ── URL bar ─────────────────────────────────────────────────────────
  // Shared flat-until-focused URL input.
  const urlInput = new Input({ bare: true })
    .grow()
    .spellcheck(false)
    .autocomplete("off")
    .placeholder("Enter a server name or yore:// address");

  function paintUrlBar(): void {
    if (!editing) urlInput.value(displayUrl(history.current()));
  }
  urlInput.onFocus(() => {
    editing = true;
    urlInput.value(history.current()?.url || "");
    urlInput.selectAll();
  });
  urlInput.onBlur(() => {
    editing = false;
    // Keep the entered address until navigation commits it. Clicking Go blurs
    // this input before submit() reads it; restoring history here loses the edit.
  });

  function setLoading(isLoading: boolean): void {
    loading.set(isLoading);
  }

  function setLabel(label: string | null): void {
    cx.window.title(label || "Surf");
  }

  function updateNavButtons(): void {
    canBack.set(history.canBack());
    canForward.set(history.canForward());
  }

  // Surface mode: window/status pages stay on the iframe; content can swap
  // to the Gecko WebView when yore.surf.gecko is on (#875).
  const useEngine = signal(false);

  function setSrc(url: string): void {
    useEngine.set(false);
    frame.sandbox(ASSET_SANDBOX).source(url);
  }
  function setSrcdoc(html: string): void {
    useEngine.set(false);
    frame.sandbox(SRCDOC_SANDBOX).document(html);
  }

  // Render a page body into the frame. `isHtml` pages (.html) skip the
  // Markdown pass — the body is already HTML; the window wrapper still applies.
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
    geckoDebug("Surf location", {
      info,
      kind,
      current: history.current()?.url,
      back: history.canBack(),
      forward: history.canForward(),
    });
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
    frame.hidden();
    setLoading(true);
    try {
      // Two rAFs: let flex/absolute layout assign the real content-box size
      // before Gecko reads canvas.clientWidth/Height at boot.
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      engineView.load({ url, pubkey: pubkey ?? null });
    } catch {
      // engineView reports status/overlay; keep the surface visible
    }
    pendingLoad = false;
  }

  // ── Sidebar (server discovery) ──────────────────────────────────────

  function makeItem(value: string, label: string): SidebarItemSpec {
    return {
      id: value,
      label: new Span(label).ellipsis().maxW(percent(100)),
      // Server rows stack name-over-host (classic flex-direction override on
      // the light-DOM host element).
      configure: (w) => void w.flexCol().items("start").gap(0),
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
      .h(percent(100));
  });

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
      await loadInEngine(
        `yore://${resolved.hostname || resolved.pubkey}${resolved.pathWithQuery}`,
        resolved.pubkey,
      );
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
      setSrcdoc(prepareWebDocument(outcome.html));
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
    geckoDebug("Surf back", {
      current: history.current()?.url,
      back: history.canBack(),
      forward: history.canForward(),
    });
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
    geckoDebug("Surf forward", {
      current: history.current()?.url,
      back: history.canBack(),
      forward: history.canForward(),
    });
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

  const frame = new WebView()
    .referrerPolicy("no-referrer")
    .sandbox(ASSET_SANDBOX)
    .absolute()
    .inset(0)
    .fill()
    .noBorder()
    .bg(bgWindow());
  // Route in-page navigation through Surf: links go through the navigator,
  // Resolve both methods against the current page, honoring the form's action.
  // onLinkClick/submitPost are function declarations (hoisted), so this can
  // wire before their definitions below.
  frame.onLink(onLinkClick).onForm((method, fields, action) => {
    if (method === "POST") {
      void submitPost({ ...fields }, action);
      return;
    }
    const current = history.current();
    if (!current || !current.url) return;
    const href = buildGetFormUrl(resolveWebUrl(action, current.url), { ...fields });
    if (href) void navigate(href);
  });

  // Clear the loading indicator when the iframe's new srcdoc has been parsed.
  frame.onLoad(() => {
    setLoading(false);
    if (pendingLoad) pendingLoad = false;
  });

  // Gecko engine surface (#875). Injected factory keeps sdk/ free of js/ imports.
  // Absolute-fill pageSurface (same as the iframe) so the canvas isn't sized
  // to an intrinsic stub height. Starts parked; loadInEngine unparks.
  const engineView = new EngineSurface("gecko", { gecko: createGeckoController(cx.window) })
    .absolute()
    .inset(0)
    .onStatus((msg) => {
      // Boot/load chatter in the titlebar; "Done" leaves the label to onTitle
      // (document title) or the hostname from history — don't stick on Loading.
      if (msg === "Done" || msg.startsWith("Error:")) setLoading(false);
      if (msg && msg !== "Done") setLabel(msg);
      else if (msg === "Done") {
        const cur = history.current();
        setLabel(cur?.hostname || cur?.url || "Surf");
      }
    })
    .onLocation((info, kind) => {
      recordEngineLocation(info, kind);
    })
    .onTitle((title) => {
      if (title) setLabel(title);
    })
    .onNewWindow((url) => hooks.openWindow?.(url))
    .park();

  const pageSurface = new Box().grow().minH(0).minW(0).relative().child(frame).child(engineView);
  pageSurface.own(
    effect(() => {
      const eng = useEngine.get();
      frame.hidden(eng);
      if (eng) engineView.unpark();
      else engineView.park();
    }),
  );

  // POST navigates to the action with fields in the body. History retains
  // only the URL, so iframe reloads are GET requests and cannot repeat a POST.
  async function submitPost(fields: Record<string, string>, action: string): Promise<void> {
    const current = history.current();
    if (!current?.url) return;
    const resolved = resolveSurfUrl(resolveWebUrl(action, current.url));
    if (resolved.kind !== "resolved") return;
    const path = resolved.path;
    history.navigate(resolved.canonicalUrl);
    history.patchCurrent({
      pubkey: resolved.pubkey,
      hostname: resolved.hostname,
      path: resolved.pathWithQuery,
    });
    updateNavButtons();
    paintUrlBar();
    setLoading(true);
    const outcome = await submitSurfPost(resolved.pubkey, path, fields, resolved.query);
    if (outcome.kind === "success") {
      if (outcome.hostname != null) {
        history.patchCurrent({ hostname: outcome.hostname });
        paintUrlBar();
      }
      setSrcdoc(prepareWebDocument(outcome.html));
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
    void navigate(resolveWebUrl(href, history.current()?.url || ""));
  }

  // ── Toolbar ─────────────────────────────────────────────────────────

  // Standard icon tool buttons (the shared .yore-toolbar-btn--icon face).
  const navBtn = (icon: string, tip: string) => new ToolButton().icon(icon).tooltip(tip);

  const navGroup = new NavGroup({
    variant: "icon",
    back: { tooltip: "Back", enabled: canBack, onClick: () => void goBack() },
    forward: { tooltip: "Forward", enabled: canForward, onClick: () => void goForward() },
  });
  const reloadBtn = navBtn("reload", "Reload").onClick(() => {
    if (useEngine.get() && isGeckoEnabled()) {
      void engineView.reload();
      return;
    }
    const current = history.current();
    if (current) void load(current.url);
  });
  const goBtn = navBtn("enter-key", "Go").onClick(() => submit());

  const urlForm = new Form()
    .grow()
    .flexRow()
    .items("stretch")
    .m(0)
    .child(urlInput)
    .onSubmit(() => submit());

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
    .selectable()
    .tabularNums()
    .flexNone()
    .child(toggleBtn)
    .child(statusText);

  const main = new Box().grow().minW(0).flexCol().child(topbar).child(pageSurface);
  // The bindWidget wrapper `rail` is the flex item the splitter resizes
  // (classic: flex 0 0 168px on the rail itself). yore-sidebar fills it.
  const content = new SplitView(rail, main, {
    persistKey: "surf.sidebar.w",
    defaultPx: 168,
    min: 120,
    max: 360,
  }).bindShowA(sidebarShown, { persist: true, legacyKey: SIDEBAR_SHOWN_KEY });

  const root = cx.window;
  root.fill().minW(320).minH(220).child(content).child(status);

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
    raise: () => cx.window.activate(),
  };
}

export function buildSurfView(
  window: Window,
  hooks: { openWindow?: (url: string) => void } = {},
): SurfView {
  return mountView(window, (cx) => surfView(cx, hooks));
}
