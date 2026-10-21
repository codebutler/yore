// Surf: one browser window. Gecko webpages with native YoreUI navigation,
// dockable bookmark and history panels, and status screens. The pages are TABS
// (tab-view.ts, one page each) in a DocumentLayout: they split, tear off into
// new Surf windows and move between them. This file is the window's chrome:
// panels, toolbar, address bar and status bar bound to the focused tab, plus
// the window's tab list (tabs.ts). YoreNet and local files reach Gecko
// through the HTTP gateways; the engine owns page rendering, links, forms,
// and session history.

import {
  Box,
  Input,
  Icon,
  StatusBar,
  Spacer,
  DockLayout,
  closePanel,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  Toolbar,
  NavGroup,
  Sidebar,
  Throbber,
  EmptyState,
  type SidebarGroup,
  type SidebarItemSpec,
  accentColor as accent,
  foregroundColor as fg,
  percent,
  Style,
  Menu,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect, untrack, type ReadSignal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
import { alertDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { getServers, onServersChanged } from "../../sdk/system/web.ts";
import type { ServerInfo } from "./store.ts";
import { createSurfTabs } from "./tabs.ts";
import {
  DocumentLayout,
  type DocumentAdoptRequest,
  type DocumentLayoutTab,
  type DocumentTearOffRequest,
} from "../../sdk/gui/document-layout.ts";
import { createSurfTab, type SurfTabView } from "./tab-view.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { displayUrl, fileUrlToVfs, isHttp, isSurf, normalizeInput } from "./address.ts";
import { surfBookmarks } from "./bookmarks.ts";

function initialDockLayout() {
  const base = closePanel(
    closePanel(
      dockLayout(
        dockSplit(
          "x",
          [
            dockTabs(["bookmarks", "history"]),
            dockSplit("y", [dockCenter(), dockTabs(["console"])], [1, 170]),
          ],
          [200, 1],
        ),
      ),
      "console",
    ),
    "history",
  );
  return isMobile() ? closePanel(base, "bookmarks") : base;
}

/** The window a tab is in, and how to open a tab beside it there. A record
 *  moving to another window gets that window's home. */
export interface TabHome {
  readonly window: Window;
  openBeside(url: string, after: string): void;
}

/** One tab's record: what the layout draws, and the live page. */
export interface SurfTab extends DocumentLayoutTab {
  readonly id: string;
  readonly title: ReadSignal<string>;
  readonly icon: ReadSignal<string>;
  readonly view: SurfTabView;
  home: TabHome;
}

export interface SurfViewOpts {
  /** A tab id unique across every Surf window (a tab keeps it when it moves). */
  mintId(): string;
  /** Ctrl/⌘+N: a new Surf window with one blank tab. */
  newWindow(): void;
  /** A tab dropped here from another Surf window: move its record in. */
  adopt(request: DocumentAdoptRequest): void;
  /** Opens a torn-off tab's new window. */
  readonly windowHost: (request: DocumentTearOffRequest) => void;
  /** The last tab left this window. */
  onEmpty(): void;
}

export interface SurfView {
  /** A new tab in this window: at the end, or right after `after` (in its
   *  group); in front unless `background`. */
  openTab(
    url?: string | null,
    options?: { after?: string | null; background?: boolean },
  ): Promise<SurfTab>;
  hasTab(id: string): boolean;
  /** Take a tab out to move it to another window (its page stays alive). */
  detachTab(id: string): SurfTab | null;
  adoptTab(tab: SurfTab): void;
  tabCount(): number;
  /** The focused tab's page: what the scripting verbs act on. */
  navigate(url: string): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): Promise<void>;
  currentUrl(): string | null;
  /** Set the window's frame (a torn-off tab's new window, before it shows). */
  place(rect: { x: number; y: number; width: number; height: number }): void;
  raise(): void;
  /** The titlebar menu's tab and window commands, with their keys. */
  readonly titleMenu: Menu;
  dispose(): void;
}

function surfView(cx: ViewCx, opts: SurfViewOpts): Omit<SurfView, "dispose"> & { root: Window } {
  const tabs = createSurfTabs<SurfTab>();
  const focused = computed(() => {
    const id = tabs.active.get();
    return tabs.tabs.get().find((tab) => tab.id === id) ?? null;
  });
  const home: TabHome = {
    window: cx.window,
    openBeside: (url, after) => void openTab(url, { after, background: true }),
  };

  let editing = false;
  let addressBeforeBlur: string | null = null;
  const serversTick = signal(0);
  const bookmarks = surfBookmarks();
  // The sidebar's selection: the focused tab's server.
  const activeValue = signal<string | null>(null);

  const servers = (): ServerInfo[] => getServers() as ServerInfo[];

  // ── Tabs ────────────────────────────────────────────────────────────

  function makeTab(id: string): SurfTab {
    // The page asks its record for its window and neighbours, so they follow
    // the tab when it moves to another window.
    let record: SurfTab | null = null;
    const view = createSurfTab({
      name: id,
      openTab: (url) => record?.home.openBeside(url, id),
    });
    record = {
      id,
      title: view.title,
      icon: view.icon,
      closable: true,
      home,
      view,
    };
    return record;
  }

  async function openTab(
    url?: string | null,
    options: { after?: string | null; background?: boolean } = {},
  ): Promise<SurfTab> {
    const tab = makeTab(opts.mintId());
    if (options.after || options.background) layout.placeNext(tab.id, options);
    tabs.add(tab, options);
    if (url) await tab.view.navigate(url);
    return tab;
  }

  function closeTab(id: string): void {
    const tab = tabs.remove(id);
    // The layout disposes a pane it built; a background tab never shown has
    // none, so its page (engine, subscriptions) goes here.
    tab?.view.dispose();
  }

  function cycle(step: 1 | -1): void {
    const strip = layout.focusedTabs();
    const at = strip.indexOf(tabs.active.get() ?? "");
    if (strip.length < 2 || at < 0) return;
    tabs.active.set(strip[(at + step + strip.length) % strip.length]!);
  }

  // ── URL bar ─────────────────────────────────────────────────────────
  // Shared flat-until-focused URL input, following the focused tab.
  const urlInput = new Input({ bare: true })
    .grow()
    .spellcheck(false)
    .autocomplete("off")
    .placeholder("Enter a web address or server name");

  effect(() => {
    const value = focused.get()?.view.address.get() ?? "";
    // A bar being typed in keeps what is typed.
    if (!editing)
      untrack(() => {
        addressBeforeBlur = null;
        urlInput.value(value);
      });
  });
  urlInput.onFocus(() => {
    editing = true;
    addressBeforeBlur = null;
    urlInput.value(untrack(() => focused.get())?.view.editAddress() ?? "");
    urlInput.selectAll();
  });
  urlInput.onBlur(() => {
    addressBeforeBlur = urlInput.getValue();
    editing = false;
    const tab = untrack(() => focused.get());
    // Restore the friendly label after inspecting/copying the full key. Keep
    // an edited address: clicking Go blurs before submit() reads that draft.
    if (urlInput.getValue() === (tab?.view.editAddress() ?? ""))
      urlInput.value(tab?.view.address.get() ?? "");
  });

  async function navigate(url: string): Promise<void> {
    const tab = untrack(() => focused.get());
    if (tab) await tab.view.navigate(url);
    else await openTab(url);
  }

  function submit(): void {
    // Go is clicked after blur; use the edited/key address captured there.
    const value = (addressBeforeBlur ?? urlInput.getValue()).trim();
    if (!value) return;
    urlInput.blur();
    void navigate(value);
  }
  urlInput.onEnter(() => submit());

  // The window title and the bookmark highlight: the focused tab's.
  effect(() => {
    const label = focused.get()?.view.label.get() || "Surf";
    untrack(() => cx.window.title(label));
  });
  effect(() => {
    const view = focused.get()?.view;
    view?.address.get();
    const host = view?.host.get() ?? null;
    const saved = bookmarks.entries.get().find((entry) => entry.url === view?.currentUrl());
    untrack(() => activeValue.set(host ?? (saved ? `bookmark:${saved.url}` : null)));
  });

  // ── Bookmarks (saved links and discovered servers) ──────────────────

  const bookmarkUrl = (input: string): string | null => {
    const url = normalizeInput(input);
    return isSurf(url) || isHttp(url) || !!fileUrlToVfs(url) ? url : null;
  };

  async function addBookmark(url = "", title = ""): Promise<void> {
    const raw = await promptDialog("Address to bookmark:", {
      title: "Add Bookmark",
      defaultValue: url,
      parent: cx.window,
      okLabel: "Next",
    });
    if (raw === null) return;
    const normalized = bookmarkUrl(raw);
    if (!normalized) {
      void alertDialog("Enter a yore://, file://, or http(s):// address.", {
        title: "Add Bookmark",
        parent: cx.window,
      });
      return;
    }
    const label = await promptDialog("Name for this bookmark:", {
      title: "Add Bookmark",
      defaultValue: title || normalized,
      parent: cx.window,
      okLabel: "Save",
    });
    if (label?.trim()) bookmarks.save(normalized, label);
  }

  function bookmarkCurrent(): void {
    const tab = untrack(() => focused.get());
    const url = tab?.view.currentUrl();
    if (!tab || !url) {
      void addBookmark();
      return;
    }
    bookmarks.save(url, tab.title.get() === "New Tab" ? url : tab.title.get());
  }

  async function editBookmark(url: string): Promise<void> {
    const bookmark = bookmarks.entries.get().find((entry) => entry.url === url);
    if (!bookmark) return;
    const title = await promptDialog("Name for this bookmark:", {
      title: "Edit Bookmark",
      defaultValue: bookmark.title,
      parent: cx.window,
      okLabel: "Next",
    });
    if (!title?.trim()) return;
    const raw = await promptDialog("Bookmark address:", {
      title: "Edit Bookmark",
      defaultValue: bookmark.url,
      parent: cx.window,
      okLabel: "Save",
    });
    if (raw === null) return;
    const next = bookmarkUrl(raw);
    if (!next) {
      void alertDialog("Enter a yore://, file://, or http(s):// address.", {
        title: "Edit Bookmark",
        parent: cx.window,
      });
      return;
    }
    if (next !== url) bookmarks.remove(url);
    bookmarks.save(next, title);
  }

  function makeItem(value: string, label: string): SidebarItemSpec {
    return {
      id: value,
      label: new Text(label).style("inline").ellipsis().maxW(percent(100)),
      // Server rows stack name-over-host.
      stacked: true,
    };
  }

  function addBookmarkMenu(x: number, y: number): void {
    openContextMenu(
      x,
      y,
      new Menu()
        .add(new Menu("Bookmark This Page").onClick(bookmarkCurrent))
        .add(new Menu("Add Bookmark…").onClick(() => void addBookmark())),
      desktopEnvironment(),
    );
  }

  // Rebuilds on server changes only; the current selection is a shared Signal
  // so a rebuild never loses the active highlight.
  const rail = bindWidget(() => {
    serversTick.get();
    const saved = bookmarks.entries.get();

    const all = servers();
    const me = all.find((s) => s.isSelf);
    const peers = all.filter((s) => !s.isSelf).sort((a, b) => a.hostname.localeCompare(b.hostname));

    const groups: SidebarGroup[] = [];
    if (saved.length)
      groups.push({
        header: "Saved",
        items: saved.map((entry) => makeItem(`bookmark:${entry.url}`, entry.title)),
      });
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
      .onChange(
        (value) =>
          void navigate(
            value.startsWith("bookmark:") ? value.slice("bookmark:".length) : `yore://${value}/`,
          ),
      )
      .onItemContextMenu(({ id, clientX, clientY }) => {
        if (!id.startsWith("bookmark:")) {
          addBookmarkMenu(clientX, clientY);
          return;
        }
        const items = new Menu();
        const url = id.slice("bookmark:".length);
        items
          .add(new Menu("Edit Bookmark…").onClick(() => void editBookmark(url)))
          .add(new Menu("Remove Bookmark").onClick(() => bookmarks.remove(url)))
          .add(new Menu().separator());
        items
          .add(new Menu("Bookmark This Page").onClick(bookmarkCurrent))
          .add(new Menu("Add Bookmark…").onClick(() => void addBookmark()));
        openContextMenu(clientX, clientY, items, desktopEnvironment());
      })
      .wFull()
      .grow()
      .minH(0)
      .child(
        new Box()
          .grow()
          .minH(0)
          .onRightClick(({ x, y }) => addBookmarkMenu(x, y)),
      );
  })
    .flexCol()
    .grow()
    .minW(0)
    .minH(0);

  // ── Pages ───────────────────────────────────────────────────────────

  const newTabBtn = new Button()
    .look("ghost")
    .flexNone()
    .w(30)
    .inlineFlex()
    .justify("center")
    .borderLeft(fg(0.1))
    .foreground(fg(0.6))
    .cursor("pointer")
    .hover(new Style().foreground(fg()).background(fg(0.08)))
    .ariaLabel("New tab")
    .tooltip("New Tab")
    .child(new Icon("plus").size(15))
    .onClick(() => void openTab());

  const layout = new DocumentLayout<SurfTab>({ key: "surf" })
    .grow()
    .minH(0)
    .minW(0)
    .bindTabs(tabs.tabs)
    .bindActiveTab(tabs.active)
    .onClose((id) => closeTab(id))
    .onEmpty(() => opts.onEmpty())
    .onAdopt((request) => opts.adopt(request))
    .onTearOff(opts.windowHost)
    .trailing(newTabBtn);
  layout.onPaneNeeded((id) => {
    const tab = tabs.tabs.get().find((t) => t.id === id);
    if (tab) layout.paneContent(id, tab.view.pane);
  });

  // A tab's engine is unparked while it is the shown tab of its group, in a
  // window on screen.
  effect(() => {
    const shown = new Set(layout.groups().map((group) => group.active));
    const away = cx.window.isSuspended();
    for (const tab of tabs.tabs.get()) untrack(() => tab.view.setShown(!away && shown.has(tab.id)));
  });

  // ── Toolbar ─────────────────────────────────────────────────────────

  // Standard icon tool buttons (the shared .yore-toolbar-btn--icon face).
  const navBtn = (icon: string, tip: string) => new Button().look("tool").icon(icon).tooltip(tip);
  const front = () => untrack(() => focused.get())?.view;

  const navGroup = new NavGroup({ variant: "icon" })
    .bindBackEnabled(computed(() => focused.get()?.view.canBack.get() ?? false))
    .bindForwardEnabled(computed(() => focused.get()?.view.canForward.get() ?? false))
    .onBack(() => void front()?.goBack())
    .onForward(() => void front()?.goForward());
  const reloadBtn = navBtn("reload", "Reload").onClick(() => void front()?.reload());
  const consoleBtn = navBtn("terminal", "Console").onClick(() => {
    dock.show("console").activatePanel("console");
  });
  const goBtn = navBtn("enter-key", "Go").onClick(() => submit());

  const urlBox = new Box().grow().flexRow().items("stretch").m(0).child(urlInput);

  const loading = computed(() => focused.get()?.view.loading.get() ?? false);
  const throbber = new Throbber("globe")
    .flexNone()
    .padX(10)
    .foreground(accent(0.85))
    .background(accent(0.1))
    .borderLeft(accent(0.4))
    .borderBottom(accent(0.3))
    .boxBorder()
    .bindLoading(loading);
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
        .child(consoleBtn)
        .child(urlBox)
        .child(goBtn),
    )
    .child(throbber);

  // ── Keys ────────────────────────────────────────────────────────────
  // Ctrl/⌘+T, W and N and Ctrl+Tab are the browser's own in a plain browser
  // tab; they reach Surf in an installed app. The titlebar menu, "+" and the
  // tab menu always do.

  cx.action("new-tab", () => void openTab());
  cx.action("close-tab", () => {
    const id = tabs.active.get();
    if (id) closeTab(id);
  });
  cx.action("new-window", () => opts.newWindow());
  cx.action("next-tab", () => cycle(1));
  cx.action("previous-tab", () => cycle(-1));
  cx.bindKeys({
    "mod+t": "new-tab",
    "mod+w": "close-tab",
    "mod+n": "new-window",
    "ctrl+tab": "next-tab",
    "ctrl+shift+tab": "previous-tab",
  });
  const command = (label: string, action: string) =>
    new Menu(label).shortcutHint(cx.shortcut(action)).onClick(() => cx.dispatch(action));
  const titleMenu = new Menu()
    .add(command("New Tab", "new-tab"))
    .add(command("New Window", "new-window"))
    .add(command("Close Tab", "close-tab").bindEnabled(computed(() => !!tabs.active.get())))
    .add(new Menu().separator())
    .add(command("Next Tab", "next-tab"))
    .add(command("Previous Tab", "previous-tab"));

  // ── Assembly ────────────────────────────────────────────────────────

  const status = new StatusBar().flexNone();

  const main = new Box().grow().minW(0).minH(0).flexCol().child(layout);
  const historyPanel = bindWidget(() => {
    const tab = focused.get();
    const snapshot = tab?.view.history.get();
    const list = new Box().flexCol().grow().minH(0).overflow("auto");
    if (!snapshot?.entries.length) return list.child(new EmptyState("No pages visited yet."));
    snapshot.entries.forEach((entry, index) => {
      const url = displayUrl(entry);
      list.child(
        new Button(url)
          .look("ghost")
          .wFull()
          .justify("start")
          .align("left")
          .padX(8)
          .padY(5)
          .background(index === snapshot.currentIndex ? accent(0.12) : fg(0))
          .tooltip(url)
          .onClick(() => void tab?.view.goToHistory(index)),
      );
    });
    return list;
  });
  const consoleInput = new Input()
    .placeholder("JavaScript expression")
    .autocomplete("off")
    .flexNone()
    .h(26);
  consoleInput.onEnter(() => {
    const expression = consoleInput.getValue().trim();
    if (!expression) return;
    consoleInput.value("");
    void front()
      ?.evaluate(expression)
      .catch(() => {});
  });
  const consolePanel = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(consoleInput)
    .child(
      bindWidget(() => {
        const lines = focused.get()?.view.consoleLines.get() ?? [];
        const list = new Box().flexCol().grow().minH(0).overflow("auto");
        if (!lines.length) return list.child(new Text("Console messages will appear here."));
        for (const line of [...lines].reverse())
          list.child(
            new Text(
              `${line.level === "error" ? "!" : line.level === "input" ? ">" : "·"} ${line.text}`,
            )
              .size(12)
              .wFull()
              .ellipsis()
              .maxW(percent(100))
              .tooltip(line.text),
          );
        return list;
      })
        .grow()
        .minH(0),
    );
  const dock = new DockLayout({ persistKey: "surf.dock", defaultLayout: initialDockLayout() })
    .panel({
      id: "bookmarks",
      title: "Bookmarks",
      icon: "bookmark",
      minWidth: 180,
      content: rail,
      headerTools: [
        new Button("Bookmark this page")
          .look("icon")
          .iconName("plus")
          .iconSize(11)
          .w(18)
          .h(18)
          .padX(0)
          .padY(0)
          .tooltip("Bookmark this page")
          .onClick(bookmarkCurrent),
      ],
    })
    .panel({
      id: "history",
      title: "History",
      icon: "clock",
      minWidth: 150,
      content: historyPanel,
    })
    .panel({
      id: "console",
      title: "Console",
      icon: "terminal",
      minWidth: 240,
      content: consolePanel,
    })
    .floating()
    .center(main)
    .grow()
    .minW(0)
    .minH(0);
  status.child(new Spacer()).child(dock.panelsButton());
  const viewMenu = new Menu("View");
  viewMenu.onOpen(() => viewMenu.replaceItems(dock.viewMenuItems()));
  cx.action("console", () => dock.show("console").activatePanel("console"));
  cx.bindKeys({ "mod+shift+j": "console" });
  titleMenu
    .add(new Menu().separator())
    .add(viewMenu)
    .add(
      new Menu("Console")
        .shortcutHint(cx.shortcut("console"))
        .onClick(() => cx.dispatch("console")),
    );

  const root = cx.window;
  root.fill().minW(320).minH(220).child(topbar).child(dock).child(status);

  // Live sidebar/server updates. Surf is multi-instance (each window has its
  // own subscription), so cleanup rides the view's own ownership root.
  onCleanup(onServersChanged(() => serversTick.set(serversTick.get() + 1)));
  // The window closing takes the pages still in it (a page that moved to
  // another window left this list first).
  onCleanup(() => {
    for (const tab of untrack(() => tabs.tabs.get())) tab.view.dispose();
  });

  return {
    root,
    openTab,
    hasTab: (id) => tabs.has(id),
    detachTab: (id) => tabs.remove(id),
    adoptTab(tab) {
      tab.home = home;
      tabs.add(tab);
    },
    tabCount: () => untrack(() => tabs.tabs.get()).length,
    navigate,
    goBack: async () => front()?.goBack(),
    goForward: async () => front()?.goForward(),
    reload: async () => front()?.reload(),
    currentUrl: () => front()?.currentUrl() ?? null,
    place: (rect) =>
      void cx.window.setGeometry({
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
      }),
    raise: () => cx.window.activate(),
    titleMenu,
  };
}

export function buildSurfView(window: Window, opts: SurfViewOpts): SurfView {
  return mountView(window, (cx) => surfView(cx, opts));
}
