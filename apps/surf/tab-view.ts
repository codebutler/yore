// One Surf page: its history, status screens and Gecko engine. view.ts holds
// a window's chrome (sidebar, address bar, status bar) and binds it to the
// focused tab's signals; this file is everything that belongs to one page.
//
// A tab is built in its own reactive root, owned by its pane: when its tab
// closes the pane is disposed and the page with it. A pane moving to another
// window (DocumentLayout hands it over alive) keeps its page, history and
// engine.
//
// A tab's engine boots only once the tab is SHOWN (the active tab of its
// group, in a window on screen): a load asked for while the tab is not shown
// waits for its first showing — the engine surface drops actions while it is
// not mounted, and Gecko sizes its canvas from the laid-out box at boot.
// `setShown(false)` parks the engine: hidden, not resized and not polled for
// its location and title. A parked engine that has booted still runs its
// page: the Gecko disc has no command to make its browser inactive yet, so a
// tab seen once costs a live engine.
//
// `localStorage["yore.app.surf.tabDebug"]="1"` traces shown / park / load /
// held as `[surf-tabs]` lines.

import { after } from "../../sdk/std/timers.ts";
import { dbg as geckoDebug } from "../../sdk/lib/gecko/chrome.ts";
import {
  Box,
  EngineSurface,
  type Widget,
  foregroundColor as fg,
  windowColor as bgWindow,
  Text,
} from "../../sdk/gui/toolkit.ts";
import {
  computed,
  effect,
  onCleanup,
  root,
  signal,
  untrack,
  type ReadSignal,
} from "../../sdk/std/signal.ts";
import { getAppValue } from "../../sdk/system/prefs.ts";
import { hostnameFor, onReady, fetchPage } from "../../sdk/system/web.ts";
import { networkState } from "../../sdk/system/yorenet.ts";
import type { ReverseUrl } from "../../sdk/lib/gecko/url.ts";
import type { LocationChangeKind } from "../../sdk/lib/gecko/poller.ts";
import {
  fileUrlToVfs,
  isSurf,
  isHttp,
  normalizeInput,
  displayUrl,
  canonicalUrl,
  createHistory,
  resolveSurfHost,
  resolveSurfUrl,
  type HistorySnapshot,
} from "./store.ts";

function dbg(...values: unknown[]): void {
  const flag = getAppValue("surf", "tabDebug");
  if (flag === 1 || flag === true || flag === "1") console.debug("[surf-tabs]", ...values);
}

export interface SurfTabOptions {
  /** The tab's name in traces (its id). */
  readonly name: string;
  /** The page asked for a new window (target=_blank, a middle-click). */
  openTab(url: string): void;
  /** Wait for layout to settle before the engine reads its size (two frames
   *  in the browser; tests pass an immediate one). */
  readonly frames?: () => Promise<void>;
}

export interface SurfTabView {
  readonly pane: Widget;
  /** What the window title shows: the page title, a status, or null. */
  readonly label: ReadSignal<string | null>;
  /** The tab's title: the label, else "New Tab". */
  readonly title: ReadSignal<string>;
  /** `loader` while loading, `globe` otherwise. */
  readonly icon: ReadSignal<string>;
  readonly loading: ReadSignal<boolean>;
  readonly canBack: ReadSignal<boolean>;
  readonly canForward: ReadSignal<boolean>;
  readonly history: ReadSignal<HistorySnapshot>;
  /** What an address bar shows while it is not being edited. */
  readonly address: ReadSignal<string>;
  /** The sidebar row for the page's server (a pubkey), when it has one. */
  readonly host: ReadSignal<string | null>;
  readonly consoleLines: ReadSignal<readonly { level: "log" | "error" | "input"; text: string }[]>;
  evaluate(js: string): Promise<string>;
  /** What an address bar shows once focused (the real address). */
  editAddress(): string;
  navigate(url: string): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  goToHistory(index: number): Promise<void>;
  reload(): Promise<void>;
  currentUrl(): string | null;
  setShown(shown: boolean): void;
  dispose(): void;
}

// About two display frames, on every host (the native desktop has no
// requestAnimationFrame for a program to call).
const twoFrames = () => new Promise<void>((resolve) => void after(32, resolve));

export function createSurfTab(options: SurfTabOptions): SurfTabView {
  return untrack(() => root((dispose) => build(options, dispose)));
}

function build(options: SurfTabOptions, disposeRoot: () => void): SurfTabView {
  const serial = options.name;
  const frames = options.frames ?? twoFrames;
  const history = createHistory();
  let requestedUrl: string | null = null;
  // A yore:// url awaiting connectivity — re-loaded automatically when the
  // web becomes reachable (see the onReady / networkState subscriptions).
  let pendingReload: string | null = null;
  let disposed = false;

  const label = signal<string | null>(null);
  const loading = signal(false);
  const canBack = signal(false);
  const canForward = signal(false);
  const historySnapshot = signal<HistorySnapshot>(history.snapshot());
  const address = signal("");
  const host = signal<string | null>(null);
  const consoleLines = signal<readonly { level: "log" | "error" | "input"; text: string }[]>([]);
  const appendConsole = (level: "log" | "error" | "input", text: string) => {
    consoleLines.set([...consoleLines.get().slice(-199), { level, text: text.slice(0, 4000) }]);
  };
  const showingPage = signal(false);
  const shown = signal(false);
  /** The engine load waiting for this tab to be shown and mounted. */
  let queued: { url: string; pubkey: string | null } | null = null;
  let flushing = false;

  const setLabel = (value: string | null) => label.set(value);
  const setLoading = (value: boolean) => loading.set(value);

  function paintAddress(): void {
    address.set(displayUrl(history.current()));
  }

  function updateNavButtons(): void {
    canBack.set(history.canBack() || (!showingPage.get() && !!history.current()));
    canForward.set(history.canForward());
    historySnapshot.set(history.snapshot());
  }

  const messageHeading = new Text().size(22).weight(600);
  const messageBody = new Text().size(16);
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

  // The engine starts parked and boots only when an address is opened and
  // the tab is on screen.
  // Its pickers and prompts belong to the window it is in when they open
  // (the surface finds it), so they follow the tab to another window.
  const engineView = new EngineSurface("gecko")
    .absolute()
    .inset(0)
    .onStatus((msg) => {
      // Boot/load chatter in the label; "Done" leaves it to onTitle
      // (document title) or the hostname from history — don't stick on Loading.
      if (!showingPage.get()) return;
      if (msg === "Done" || msg.startsWith("Error:")) setLoading(false);
      if (msg && msg !== "Done") setLabel(msg);
      else if (msg === "Done") {
        const cur = history.current();
        setLabel(cur?.hostname || cur?.url || null);
      }
    })
    .onLocation(({ location, change }) => recordEngineLocation(location, change))
    .onTitle((title) => {
      if (showingPage.get() && title) setLabel(title);
    })
    .onNewWindow((url) => {
      void openRequestedLink(url);
    })
    .onConsole((level, text) => appendConsole(level, text))
    .park();

  const pane = new Box().grow().minH(0).minW(0).relative().child(messageView).child(engineView);
  pane.own(() => api.dispose());

  async function openRequestedLink(url: string): Promise<void> {
    if (!isSurf(url)) return options.openTab(url);
    let path: string;
    try {
      path = new URL(url).pathname;
    } catch {
      return options.openTab(url);
    }
    if (!/^\/\.yore\/proof\/[a-f0-9]{128}$/.test(path)) return options.openTab(url);
    const resolved = resolveSurfUrl(url);
    if (resolved.kind !== "resolved") return options.openTab(url);
    try {
      const response = await fetchPage(resolved.pubkey, path, {});
      const { inspectProof } = await import("../../sdk/system/proof-inspector.ts");
      await inspectProof(response.body);
    } catch {
      const { alertDialog } = await import("../../sdk/system/dialog.ts");
      await alertDialog("This proof could not be loaded.", { title: "Signature Inspector" });
    }
  }

  // Only a shown page's engine is unparked (laid out and on screen).
  effect(() => {
    const run = shown.get() && showingPage.get();
    untrack(() => {
      dbg(serial, run ? "unpark" : "park", { shown: shown.get(), page: showingPage.get() });
      if (run) engineView.unpark();
      else engineView.park();
    });
  });

  function showMessage(heading: string, body: string): void {
    showingPage.set(false);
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
    const url = canonicalUrl(info);
    const hostname = info.kind === "yore" ? hostnameFor(info.pubkey) || info.hostname : null;
    if (kind === "seed" || kind === "redirect") {
      if (info.kind === "yore") {
        history.patchCurrent({
          url,
          pubkey: info.pubkey,
          hostname,
          path: info.path,
        });
      } else {
        history.patchCurrent({ url, pubkey: null, hostname: null, path: null });
      }
      paintAddress();
      updateNavButtons();
      return;
    }
    // Already synced (e.g. Surf Back popped the stack, then engine.back fired).
    const cur = history.current();
    if (cur && (cur.url === url || displayUrl(cur) === url)) {
      paintAddress();
      return;
    }
    // in-page navigation — append history without re-loading the engine
    history.navigate(url);
    if (info.kind === "yore") {
      history.patchCurrent({
        pubkey: info.pubkey,
        hostname,
        path: info.path,
      });
    }
    updateNavButtons();
    paintAddress();
    syncHost(url);
  }

  /** Hand the queued load to the engine once the tab is shown and mounted. */
  async function flushLoad(): Promise<void> {
    if (flushing || !queued || !shown.get() || disposed) return;
    flushing = true;
    try {
      // Let flex/absolute layout assign the real content-box size before
      // Gecko reads the canvas size at boot; a pane that is still being
      // placed (just shown, or just moved) gets a few more frames.
      for (let tries = 0; tries < 30; tries++) {
        await frames();
        if (disposed || !shown.get()) return;
        if (engineView.lifecycle === "mounted") break;
      }
      const load = queued;
      if (!load || engineView.lifecycle !== "mounted") {
        dbg(serial, "held", load?.url, "not mounted");
        return;
      }
      queued = null;
      dbg(serial, "load", load.url);
      engineView.load(load);
    } finally {
      flushing = false;
    }
  }

  async function loadInEngine(url: string, pubkey?: string | null): Promise<void> {
    showPage();
    setLoading(true);
    queued = { url, pubkey: pubkey ?? null };
    if (!shown.get()) dbg(serial, "held", url, "not shown");
    await flushLoad();
  }

  function syncHost(url: string): void {
    const pubkey = resolveSurfHost(url);
    if (pubkey) host.set(pubkey);
  }

  async function load(url: string): Promise<void> {
    requestedUrl = url;
    pendingReload = null;
    address.set(url);
    setLoading(true);
    syncHost(url);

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
        updateNavButtons();
        paintAddress();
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
      updateNavButtons();
      await loadInEngine(url);
      return;
    }
    showMessage(
      "Unsupported address",
      `Surf can open yore://, file://, and http(s):// addresses. ${url} uses an unsupported address type.`,
    );
  }

  function setBlank(): void {
    showMessage(
      "Where to?",
      "Browse YoreNet, local documents, and the web. Pick a server from the sidebar, open My Site, or enter a web address.",
    );
    address.set("");
    setLabel(null);
    history.clear();
    host.set(null);
    updateNavButtons();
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
      paintAddress();
      setLabel(history.current()!.hostname || requestedUrl);
      return;
    }
    const next = history.goBack();
    if (!next) return;
    updateNavButtons();
    requestedUrl = next.url;
    showPage();
    paintAddress();
    engineView.back();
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
    updateNavButtons();
    requestedUrl = next.url;
    showPage();
    paintAddress();
    engineView.forward();
  }

  async function goToHistory(index: number): Promise<void> {
    const { entries, currentIndex } = history.snapshot();
    if (index < 0 || index >= entries.length || currentIndex < 0) return;
    while (history.snapshot().currentIndex > index) await goBack();
    while (history.snapshot().currentIndex < index) await goForward();
  }

  async function reload(): Promise<void> {
    if (showingPage.get()) engineView.reload();
    else if (requestedUrl) await load(requestedUrl);
  }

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
        showMessage("You're offline", "Connect to YoreNet to browse the peer web.");
      }
    }),
  );

  updateNavButtons();
  setBlank();

  const api: SurfTabView = {
    pane,
    label,
    title: computed(() => label.get() || "New Tab"),
    icon: computed(() => (loading.get() ? "loader" : "globe")),
    loading,
    canBack,
    canForward,
    history: historySnapshot,
    address,
    host,
    consoleLines,
    async evaluate(js) {
      appendConsole("input", js);
      try {
        const result = await engineView.evaluate(js);
        appendConsole("log", result || "undefined");
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendConsole("error", message);
        throw error;
      }
    },
    editAddress: () => (showingPage.get() ? canonicalUrl(history.current()) : requestedUrl) || "",
    navigate: (url) => load(normalizeInput(url)),
    goBack,
    goForward,
    goToHistory,
    reload,
    currentUrl: () => (showingPage.get() ? history.current()?.url || null : requestedUrl),
    setShown(next) {
      if (disposed || untrack(() => shown.get()) === next) return;
      dbg(serial, next ? "shown" : "hidden");
      shown.set(next);
      if (next) void flushLoad();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      dbg(serial, "dispose");
      queued = null;
      disposeRoot();
      if (pane.lifecycle !== "disposed") pane.dispose();
    },
  };
  return api;
}
