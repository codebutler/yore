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
//
// A `view-source:` address is a third state beside the page and the status
// screen: the source text in a read-only CodeEditor, the engine parked and
// left on whatever page it last showed. View Source on an open page asks that
// page's engine for the text (`pageSource`), so it reaches anything the page
// could; a typed address or a Reload fetches it from the desktop
// (`fetchSourceText`).

import type { EngineSurfaceLocation } from "../../sdk/gui/engines.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { after } from "../../sdk/std/timers.ts";
import { dbg as geckoDebug } from "../../sdk/lib/gecko/chrome.ts";
import {
  Box,
  CodeEditor,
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
  fetchSourceText,
  isViewSource,
  viewSourceTarget,
  viewSourceUrl,
  sourceLanguage,
  sameAddress,
  SourceUnavailable,
  type Current,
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
  openTab(url: string): unknown;
  /** Shows a page this one's page opened (a sign-in window), which its engine
   *  has made already. */
  openPage(url: string, opened: number): unknown;
  /** The page closed itself. */
  close(): unknown;
  /** Wait for layout to settle before the engine reads its size (two frames
   *  in the browser; tests pass an immediate one). */
  readonly frames?: () => Promise<void>;
}

/** What a page answers when asked for its source: Gecko fetches the page's
 *  address again (synchronously, through its own network and cache, so it
 *  reaches every address the page could) and hands back the text as served,
 *  before any script ran. A page reached by a form POST is fetched again with
 *  GET, as View Source does in other browsers. */
const PAGE_SOURCE =
  "(function(){try{var x=new XMLHttpRequest();x.open('GET',location.href,false);" +
  "x.overrideMimeType('text/plain');x.send();" +
  "return JSON.stringify({status:x.status,text:x.responseText})}" +
  "catch(e){return JSON.stringify({error:String(e)})}})()";

export interface SurfTabView {
  readonly pane: Widget;
  /** What the window title shows: the page title, a status, or null. */
  readonly label: ReadSignal<string | null>;
  /** The tab's title: the label, else "New Tab". */
  readonly title: ReadSignal<string>;
  /** `loader` while loading, `code` for a page's source, `globe` otherwise. */
  readonly icon: ReadSignal<string>;
  /** A page is showing, so View Source has something to show. */
  readonly hasPage: ReadSignal<boolean>;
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
  /** The showing page's source text, from its engine (rejects when the
   *  engine cannot answer). */
  pageSource(): Promise<string>;
  /** The `view-source:` address of the showing page, in its friendly form. */
  viewSourceAddress(): string | null;
  /** What an address bar shows once focused (the real address). */
  editAddress(): string;
  /** Open an address. For a `view-source:` address, `source` is its text
   *  when the caller already has it. */
  navigate(url: string, options?: { readonly source?: string }): Promise<void>;
  /** Show a page another tab's page opened. */
  showOpened(url: string, opened: number): Promise<void>;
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
  const readDisposed = () => disposed;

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
  const showingSource = signal(false);
  /** Source text already fetched, by view-source address: Back and Forward
   *  onto one show it again without fetching. */
  const sources = new Map<string, string>();
  /** The canonical address the engine is on, so leaving a source entry
   *  returns to it without loading anything. */
  let engineAt: string | null = null;
  const shown = signal(false);
  /** The engine load waiting for this tab to be shown and mounted. */
  let queued: { url: string; pubkey: string | null; opened?: number } | null = null;
  let flushing = false;
  const readQueued = () => queued;

  /** The page's own label, kept while its source is showing: the engine
   *  does not announce an unchanged title again when the page comes back. */
  let pageLabel: string | null = null;
  const setLabel = (value: string | null) => {
    label.set(value);
    if (untrack(() => showingPage.get())) pageLabel = value;
  };
  const setLoading = (value: boolean) => {
    loading.set(value);
  };

  function paintAddress(): void {
    address.set(displayUrl(history.current()));
  }

  /** A status screen is up over the current page entry (an address that
   *  failed to load is not in history), so Back is one step away from it. A
   *  source entry that failed is in history: Back steps off it. */
  function overPage(): boolean {
    const current = history.current();
    return !showingPage.get() && !showingSource.get() && !!current && !isViewSource(current.url);
  }

  function updateNavButtons(): void {
    canBack.set(history.canBack() || overPage());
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
    .onLocation(({ location, change }) => {
      recordEngineLocation(location, change);
    })
    .onTitle((title) => {
      if (showingPage.get() && title) setLabel(title);
    })
    .onNewWindow((url, opened) => {
      if (opened === null) launch(() => openRequestedLink(url));
      else options.openPage(url, opened);
    })
    .onPageClose(() => {
      options.close();
    })
    .onConsole((level, text) => {
      appendConsole(level, text);
    })
    .park();

  const sourceView = new CodeEditor().readOnly(true).lineNumbers().absolute().inset(0).hidden();

  const pane = new Box()
    .grow()
    .minH(0)
    .minW(0)
    .relative()
    .child(messageView)
    .child(engineView)
    .child(sourceView);
  pane.own(() => {
    api.dispose();
  });

  function launch(operation: () => Promise<unknown>): void {
    // Tab callbacks may move or dispose their pane synchronously; retain the
    // actual environment before invoking them, including opaque openTab work.
    const owner = mountedEnvironmentOf(pane);
    const completion = operation();
    if (owner) owner.retirement.own(completion);
    else {
      void completion.catch((error: unknown) => {
        try {
          console.error("[surf-tabs] detached operation failed:", error);
        } catch {
          /* diagnostic only */
        }
      });
    }
  }

  function launchLoad(url: string): void {
    launch(() => load(url));
  }

  async function openRequestedLink(url: string): Promise<unknown> {
    // A page may not open a view-source: tab (other browsers refuse it too):
    // only the user does, by typing one or choosing View Source.
    if (isViewSource(url)) return;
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
    return;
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

  function hideSource(): void {
    showingSource.set(false);
    sourceView.hidden();
  }

  function showMessage(heading: string, body: string): void {
    showingPage.set(false);
    hideSource();
    messageView.hidden(false);
    messageHeading.text(heading);
    messageBody.text(body);
    setLabel(heading);
    setLoading(false);
    updateNavButtons();
  }

  function showPage(): void {
    showingPage.set(true);
    hideSource();
    messageView.hidden();
    updateNavButtons();
  }

  function recordEngineLocation(info: EngineSurfaceLocation, kind: LocationChangeKind): void {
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
    engineAt = url;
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
        if (readDisposed() || !shown.get()) return;
        if (engineView.lifecycle === "mounted") break;
      }
      const load = readQueued();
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
    engineAt = history.current()?.url ?? null;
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

  /** Show a view-source address's text: `source` when given, else one
   *  fetched before, else fetched now (`refetch` skips what was fetched). */
  async function showSource(url: string, source?: string, refetch = false): Promise<void> {
    const target = viewSourceTarget(url);
    if (!target) {
      showMessage("Unsupported address", `${url} does not name an address to show the source of.`);
      return;
    }
    if (source !== undefined) sources.set(url, source);
    let text = refetch ? undefined : sources.get(url);
    if (text === undefined) {
      showingPage.set(false);
      setLabel("Loading…");
      setLoading(true);
      try {
        text = await fetchSourceText(target);
        sources.set(url, text);
      } catch (error) {
        // A Reload that cannot fetch again keeps the text it has.
        text = sources.get(url);
        if (text === undefined) {
          if (disposed || history.current()?.url !== url) return;
          if (error instanceof SourceUnavailable) showMessage(error.heading, error.message);
          else showMessage("Source unavailable", `The source of ${target} could not be loaded.`);
          return;
        }
      }
      // Stepped elsewhere while it was fetching.
      if (disposed || history.current()?.url !== url) return;
    }
    showingPage.set(false);
    messageView.hidden();
    showingSource.set(true);
    sourceView.language(sourceLanguage(target)).setValue(text).setSelection({ line: 1, col: 1 });
    sourceView.hidden(false);
    setLabel(`Source of ${target}`);
    setLoading(false);
    updateNavButtons();
  }

  async function load(url: string, source?: string, refetch = false): Promise<void> {
    requestedUrl = url;
    pendingReload = null;
    address.set(url);
    setLoading(true);
    syncHost(url);

    if (isViewSource(url)) {
      // The source of the page this tab is showing (typed in front of its
      // address) comes from its engine, like View Source.
      const target = viewSourceTarget(url);
      const current = history.current();
      if (
        source === undefined &&
        !refetch &&
        target &&
        showingPage.get() &&
        current &&
        (sameAddress(target, current.url) || sameAddress(target, displayUrl(current)))
      )
        source = await api.pageSource().catch(() => undefined);
      history.navigate(url);
      updateNavButtons();
      await showSource(url, source, refetch);
      return;
    }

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
  function currentHistoryEntry(): Current {
    const entry = history.current();
    if (!entry) throw new TypeError("Surf history no longer contains the current page");
    return entry;
  }

  async function goBack(): Promise<void> {
    geckoDebug("Surf back", {
      current: history.current()?.url,
      showingPage: showingPage.get(),
      back: history.canBack(),
      forward: history.canForward(),
    });
    pendingReload = null;
    if (overPage()) {
      requestedUrl = currentHistoryEntry().url;
      showPage();
      paintAddress();
      setLabel(currentHistoryEntry().hostname || requestedUrl);
      return;
    }
    const from = history.current();
    const next = history.goBack();
    if (!next) return;
    await step(from, next, () => engineView.back());
  }

  /** Show the history entry `next` after stepping off `from`. Between two
   *  pages the engine steps through its own session history; a source entry
   *  has no engine page, so stepping onto one shows its text, and stepping
   *  off one shows the page the engine is still on (or loads `next` when
   *  the engine is somewhere else). */
  async function step(from: Current | null, next: Current, engineStep: () => void): Promise<void> {
    updateNavButtons();
    requestedUrl = next.url;
    paintAddress();
    if (isViewSource(next.url)) {
      await showSource(next.url);
      return;
    }
    if (!from || !isViewSource(from.url)) {
      showPage();
      engineStep();
      return;
    }
    if (engineAt === next.url) {
      showPage();
      setLabel(pageLabel || next.hostname || next.url);
      return;
    }
    await loadInEngine(
      next.pubkey ? `yore://${next.hostname || next.pubkey}${next.path || "/"}` : next.url,
      next.pubkey,
    );
  }

  async function goForward(): Promise<void> {
    geckoDebug("Surf forward", {
      current: history.current()?.url,
      showingPage: showingPage.get(),
      back: history.canBack(),
      forward: history.canForward(),
    });
    pendingReload = null;
    const from = history.current();
    const next = history.goForward();
    if (!next) return;
    await step(from, next, () => engineView.forward());
  }

  async function goToHistory(index: number): Promise<void> {
    const { entries, currentIndex } = history.snapshot();
    if (index < 0 || index >= entries.length || currentIndex < 0) return;
    while (history.snapshot().currentIndex > index) await goBack();
    while (history.snapshot().currentIndex < index) await goForward();
  }

  async function reload(): Promise<void> {
    if (showingPage.get()) engineView.reload();
    else if (requestedUrl) await load(requestedUrl, undefined, true);
  }

  // Auto-retry a pending load when the web becomes reachable (room joined or
  // a peer appeared).
  onCleanup(
    onReady(() => {
      if (pendingReload) launchLoad(pendingReload);
    }),
  );
  // A cancelled/failed dial turns a pending "Connecting…" into a real offline
  // error; coming online retries the pending load.
  onCleanup(
    networkState.on((next: string, prev: string | undefined) => {
      if (prev === undefined) return;
      if (next === "online" && pendingReload) launchLoad(pendingReload);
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
    icon: computed(() => (loading.get() ? "loader" : showingSource.get() ? "code" : "globe")),
    hasPage: showingPage,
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
    async pageSource() {
      if (!showingPage.get()) throw new Error("No page is showing");
      const answer: unknown = JSON.parse(await engineView.evaluate(PAGE_SOURCE));
      if (typeof answer !== "object" || answer === null)
        throw new TypeError("The page returned an invalid source response");
      if ("error" in answer && answer.error !== undefined) {
        if (typeof answer.error !== "string")
          throw new TypeError("The page returned a non-text source error");
        throw new Error(answer.error);
      }
      if (!("text" in answer) || typeof answer.text !== "string")
        throw new Error("The page did not answer");
      return answer.text;
    },
    viewSourceAddress() {
      if (!showingPage.get()) return null;
      const url = displayUrl(history.current());
      return url ? viewSourceUrl(url) : null;
    },
    editAddress: () => (showingPage.get() ? canonicalUrl(history.current()) : requestedUrl) || "",
    navigate: (url, options) => load(normalizeInput(url), options?.source),
    async showOpened(url, opened) {
      // Where it is, it says itself: until then it is empty, whatever it asked
      // for, and the page that opened it may write in it.
      const address = "about:blank";
      dbg(serial, "opened", url);
      requestedUrl = address;
      history.navigate(address);
      engineAt = address;
      paintAddress();
      showPage();
      queued = { url: address, pubkey: null, opened };
      await flushLoad();
    },
    goBack,
    goForward,
    goToHistory,
    reload,
    currentUrl: () => (showingPage.get() ? history.current()?.url || null : requestedUrl),
    setShown(next) {
      if (disposed || untrack(() => shown.get()) === next) return;
      dbg(serial, next ? "shown" : "hidden");
      shown.set(next);
      if (next) launch(() => flushLoad());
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
