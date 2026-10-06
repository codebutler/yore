// Surf: Gecko webpages with native YoreUI navigation, sidebar, and status screens.
// YoreNet and local files reach Gecko through the HTTP gateways; the engine
// owns page rendering, links, forms, and session history.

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
  EngineSurface,
  Span,
  FieldGroup,
  Sidebar,
  Throbber,
  EmptyState,
  type SidebarGroup,
  type SidebarItemSpec,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  percent,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { getServers, onServersChanged, onReady } from "../../sdk/system/web.ts";
import { networkState } from "../../sdk/system/yorenet.ts";
import type { ReverseUrl } from "../../sdk/lib/gecko/url.ts";
import type { LocationChangeKind } from "../../sdk/lib/gecko/poller.ts";
import {
  fileUrlToVfs,
  isSurf,
  isHttp,
  normalizeInput,
  displayUrl,
  createHistory,
  resolveSurfHost,
  resolveSurfUrl,
  type ServerInfo,
} from "./store.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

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
  let requestedUrl: string | null = null;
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
    .placeholder("Enter a web address or server name");

  function paintUrlBar(): void {
    if (!editing) urlInput.value(displayUrl(history.current()));
  }
  urlInput.onFocus(() => {
    editing = true;
    urlInput.value((showingPage.get() ? history.current()?.url : requestedUrl) || "");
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
    canBack.set(history.canBack() || (!showingPage.get() && !!history.current()));
    canForward.set(history.canForward());
  }

  const showingPage = signal(false);
  const messageHeading = new Label().size(22).weight(600);
  const messageBody = new Label().size(16);
  const messageView = new Box()
    .absolute()
    .inset(0)
    .overflow("auto")
    .p(32)
    .background(bgWindow())
    .child(
      new Box()
        .flexCol()
        .gap(12)
        .maxW(640)
        .foreground(fg(0.85))
        .child(messageHeading)
        .child(messageBody),
    );

  function showMessage(heading: string, body: string): void {
    showingPage.set(false);
    engineView.park();
    messageView.hidden(false);
    messageHeading.text(heading);
    messageBody.text(body);
    setLabel(heading);
    setLoading(false);
    updateNavButtons();
  }

  function showPage(): void {
    showingPage.set(true);
    messageView.hidden();
    engineView.unpark();
    updateNavButtons();
  }

  function recordEngineLocation(info: ReverseUrl, kind: LocationChangeKind): void {
    geckoDebug("Surf location", {
      info,
      kind,
      current: history.current()?.url,
      back: history.canBack(),
      forward: history.canForward(),
    });
    if (!showingPage.get() || kind === "same") return;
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
    // Unpark synchronously before measuring the initial guest viewport.
    showPage();
    setLoading(true);
    try {
      // Two rAFs: let flex/absolute layout assign the real content-box size
      // before Gecko reads canvas.clientWidth/Height at boot.
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      engineView.load({ url, pubkey: pubkey ?? null });
    } catch {
      // engineView reports status/overlay; keep the surface visible
    }
  }

  // ── Sidebar (server discovery) ──────────────────────────────────────

  function makeItem(value: string, label: string): SidebarItemSpec {
    return {
      id: value,
      label: new Span(label).ellipsis().maxW(percent(100)),
      // Server rows stack name-over-host.
      stacked: true,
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
              .foreground(fg(0.5))
              .align("left")
          : undefined,
    });

    return new Sidebar(groups)
      .bindValue(activeValue)
      .onChange((value) => activeValue.set(value))
      .onChange((value) => void navigate("yore://" + value + "/"))
      .wFull()
      .h(percent(100));
  });

  // Statusbar count of discovered servers (peers, excluding your own site),
  // mirroring the sidebar's "Servers" section.
  const serverCount = computed(() => {
    serversTick.get();
    return servers().filter((s) => !s.isSelf).length;
  });

  const toggleBtn = new StatusToggle({
    icon: "sidebar",
    tipOn: "Hide sidebar",
    tipOff: "Show sidebar",
  })
    .bindPressed(sidebarShown)
    .onToggle((on) => sidebarShown.set(on))
    .mR(6);

  // ── Loading ─────────────────────────────────────────────────────────

  async function load(url: string): Promise<void> {
    requestedUrl = url;
    pendingReload = null;
    if (!editing) urlInput.value(url);
    setLoading(true);
    syncSidebarSelection(url);

    if (isSurf(url)) {
      const resolved = resolveSurfUrl(url);
      if (resolved.kind === "not-found") {
        showMessage("Not found", `${url} could not be loaded.`);
      } else if (resolved.kind === "connecting") {
        pendingReload = resolved.pendingReload;
        showMessage(
          "Connecting…",
          `Joining YoreNet — ${resolved.label} will load automatically once you're connected.`,
        );
      } else if (resolved.kind === "offline") {
        showMessage(
          "Server offline",
          `No server named ${resolved.label} is online right now. It may be offline, or you may still be connecting.`,
        );
      } else {
        history.navigate(resolved.canonicalUrl);
        history.patchCurrent({
          pubkey: resolved.pubkey,
          path: resolved.pathWithQuery,
          hostname: resolved.hostname,
        });
        paintUrlBar();
        setLabel(resolved.hostname || resolved.authority);
        await loadInEngine(
          `yore://${resolved.hostname || resolved.pubkey}${resolved.pathWithQuery}`,
          resolved.pubkey,
        );
      }
      return;
    }
    if (isHttp(url) || fileUrlToVfs(url)) {
      history.navigate(url);
      await loadInEngine(url);
      return;
    }
    showMessage(
      "Unsupported address",
      `Surf can open yore://, file://, and http(s):// addresses. ${url} uses an unsupported address type.`,
    );
  }

  function showOffline(): void {
    showMessage("You're offline", "Connect to YoreNet to browse the peer web.");
  }

  function setBlank(): void {
    showMessage(
      "Where to?",
      "Browse YoreNet, local documents, and the web. Pick a server from the sidebar, open My Site, or enter a web address.",
    );
    urlInput.value("");
    setLabel(null);
    history.clear();
    activeValue.set(null);
    updateNavButtons();
  }

  // ── Navigation / history ────────────────────────────────────────────

  async function navigate(url: string): Promise<void> {
    url = normalizeInput(url);
    await load(url);
  }

  // Native status screens are overlays, not documents in Gecko's history.
  // Back dismisses an unsuccessful address before stepping the engine. This
  // keeps POST bodies and scroll positions in the engine's session history.
  async function goBack(): Promise<void> {
    geckoDebug("Surf back", {
      current: history.current()?.url,
      showingPage: showingPage.get(),
      back: history.canBack(),
      forward: history.canForward(),
    });
    pendingReload = null;
    if (!showingPage.get() && history.current()) {
      requestedUrl = history.current()!.url;
      showPage();
      paintUrlBar();
      setLabel(history.current()!.hostname || requestedUrl);
      return;
    }
    const next = history.goBack();
    if (!next) return;
    requestedUrl = next.url;
    showPage();
    paintUrlBar();
    await engineView.back();
  }

  async function goForward(): Promise<void> {
    geckoDebug("Surf forward", {
      current: history.current()?.url,
      showingPage: showingPage.get(),
      back: history.canBack(),
      forward: history.canForward(),
    });
    pendingReload = null;
    const next = history.goForward();
    if (!next) return;
    requestedUrl = next.url;
    showPage();
    paintUrlBar();
    await engineView.forward();
  }

  async function reload(): Promise<void> {
    if (showingPage.get()) await engineView.reload();
    else if (requestedUrl) await load(requestedUrl);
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

  // The engine starts parked and boots only when an address is opened.
  const engineView = new EngineSurface("gecko")
    .absolute()
    .inset(0)
    .onStatus((msg) => {
      // Boot/load chatter in the titlebar; "Done" leaves the label to onTitle
      // (document title) or the hostname from history — don't stick on Loading.
      if (!showingPage.get()) return;
      if (msg === "Done" || msg.startsWith("Error:")) setLoading(false);
      if (msg && msg !== "Done") setLabel(msg);
      else if (msg === "Done") {
        const cur = history.current();
        setLabel(cur?.hostname || cur?.url || "Surf");
      }
    })
    .onLocation(({ location, change }) => recordEngineLocation(location, change))
    .onTitle((title) => {
      if (showingPage.get() && title) setLabel(title);
    })
    .onNewWindow((url) => hooks.openWindow?.(url))
    .park();

  const pageSurface = new Box()
    .grow()
    .minH(0)
    .minW(0)
    .relative()
    .child(messageView)
    .child(engineView);

  // ── Toolbar ─────────────────────────────────────────────────────────

  // Standard icon tool buttons (the shared .yore-toolbar-btn--icon face).
  const navBtn = (icon: string, tip: string) => new ToolButton().icon(icon).tooltip(tip);

  const navGroup = new NavGroup({ variant: "icon" })
    .bindBackEnabled(canBack)
    .bindForwardEnabled(canForward)
    .onBack(() => void goBack())
    .onForward(() => void goForward());
  const reloadBtn = navBtn("reload", "Reload").onClick(() => void reload());
  const goBtn = navBtn("enter-key", "Go").onClick(() => submit());

  const urlForm = new FieldGroup()
    .grow()
    .flexRow()
    .items("stretch")
    .m(0)
    .child(urlInput)
    .onSubmit(() => submit());

  const throbber = new Throbber("globe")
    .flexNone()
    .padX(10)
    .foreground(accent(0.85))
    .background(accent(0.1))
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
    persistShown: true,
  });
  sidebarShown.set(content.storedShown("a", SIDEBAR_SHOWN_KEY) ?? sidebarShown.get());
  content.bindShowA(sidebarShown);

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
    reload,
    currentUrl: () => (showingPage.get() ? history.current()?.url || null : requestedUrl),
    raise: () => cx.window.activate(),
  };
}

export function buildSurfView(
  window: Window,
  hooks: { openWindow?: (url: string) => void } = {},
): SurfView {
  return mountView(window, (cx) => surfView(cx, hooks));
}
