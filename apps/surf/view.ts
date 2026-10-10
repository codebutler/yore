// Surf: one browser window. Gecko webpages with native YoreUI navigation,
// sidebar and status screens. The pages are TABS (tab-view.ts, one page
// each) in a DocumentLayout: they split, tear off into new Surf windows and
// move between them. This file is the window's chrome — the sidebar, the
// toolbar and address bar, the status bar — bound to the focused tab, plus
// the window's tab list (tabs.ts). YoreNet and local files reach Gecko
// through the HTTP gateways; the engine owns page rendering, links, forms,
// and session history.

import {
  Box,
  Input,
  Icon,
  StatusBar,
  StatusToggle,
  SplitView,
  Toolbar,
  NavGroup,
  FieldGroup,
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
import { getServers, onServersChanged } from "../../sdk/system/web.ts";
import type { ServerInfo } from "./store.ts";
import { createSurfTabs } from "./tabs.ts";
import {
  DocumentLayout,
  type DocumentAdoptRequest,
  type DocumentLayoutTab,
  type DocumentWindowHost,
} from "../../sdk/gui/document-layout.ts";
import { createSurfTab, type SurfTabView } from "./tab-view.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

// Sidebar visibility and drag width both persist on the splitter's own
// `persistKey`, so they are global across Surf's windows (it is multi-
// instance). This pre-widget key is read once to carry an existing
// preference over.
const SIDEBAR_SHOWN_KEY = "yore.surf.sidebarShown";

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
  readonly windowHost: DocumentWindowHost;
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
  // No stored preference: shown on desktop, hidden on mobile. The 168px rail
  // crowds out the address bar on a phone; the toggle reveals it. The split
  // restores a stored preference over this (see bindShowA below).
  const sidebarShown = signal(!isMobile());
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

  // The window title and the sidebar highlight: the focused tab's.
  effect(() => {
    const label = focused.get()?.view.label.get() || "Surf";
    untrack(() => cx.window.title(label));
  });
  effect(() => {
    const host = focused.get()?.view.host.get() ?? null;
    untrack(() => activeValue.set(host));
  });

  // ── Sidebar (server discovery) ──────────────────────────────────────

  function makeItem(value: string, label: string): SidebarItemSpec {
    return {
      id: value,
      label: new Text(label).style("inline").ellipsis().maxW(percent(100)),
      // Server rows stack name-over-host.
      stacked: true,
    };
  }

  // Rebuilds on server changes only; the current selection is a shared Signal
  // so a rebuild never loses the active highlight.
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
    .pane((tab) => tab.view.pane)
    .onClose((id) => closeTab(id))
    .onEmpty(() => opts.onEmpty())
    .onAdopt((request) => opts.adopt(request))
    .windowHost(opts.windowHost)
    .trailing(newTabBtn);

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
  const goBtn = navBtn("enter-key", "Go").onClick(() => submit());

  const urlForm = new FieldGroup()
    .grow()
    .flexRow()
    .items("stretch")
    .m(0)
    .child(urlInput)
    .onSubmit(() => submit());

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
        .child(urlForm)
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

  const statusText = new Text().bindText(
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

  const main = new Box().grow().minW(0).flexCol().child(topbar).child(layout);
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
