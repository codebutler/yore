import {
  Button,
  DockLayout,
  EmptyState,
  ListView,
  Spacer,
  StatusBar,
  Text,
  Toolbar,
  ToolbarSeparator,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  computed,
  effect,
  signal,
  windowColor,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { DocumentLayout, type DocumentLayoutTab } from "../../sdk/gui/document-layout.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { promptDialog } from "../../sdk/system/dialog.ts";
import type { RemoteDesktopDirectory, RemoteHost } from "../../sdk/net/remote-desktop.ts";
import { RemoteDesktopSurface } from "../../sdk/net/remote-desktop-surface.ts";

export interface RemoteDesktopView {
  setDirectory(directory: RemoteDesktopDirectory): void;
  setHosts(hosts: readonly RemoteHost[]): void;
  setStatus(text: string): void;
  openTab(pubkey: string, invite?: string, host?: RemoteHost): void;
  dispose(): void;
}

interface ConnectionTab extends DocumentLayoutTab {
  readonly id: string;
  readonly title: ReturnType<typeof signal<string>>;
  readonly status: ReturnType<typeof signal<string>>;
  readonly surface: RemoteDesktopSurface;
}

export function buildRemoteDesktopView(
  window: Window,
  actions: { connectAddress(value: string): boolean },
): RemoteDesktopView {
  return mountView(window, (cx: ViewCx) => {
    let directory: RemoteDesktopDirectory | null = null;
    const hosts = signal<readonly RemoteHost[]>([]);
    const tabs = signal<readonly ConnectionTab[]>([]);
    const active = signal<string | null>(null);
    const globalStatus = signal("Looking for Yore desktops…");
    const activeSurface = () => tabs.get().find((tab) => tab.id === active.get())?.surface;
    const status = new Text().style("inline").bindText(
      computed(
        () =>
          tabs
            .get()
            .find((tab) => tab.id === active.get())
            ?.status.get() ?? globalStatus.get(),
      ),
    );
    const lifetime = new AbortController();
    onCleanup(() => lifetime.abort());
    const addHost = () => {
      void promptDialog("Desktop address or key:", {
        title: "Connect to desktop",
        placeholder: "npub, 64-digit key, or invite link",
        okLabel: "Connect",
        parent: window,
        signal: lifetime.signal,
      })
        .then((value) => {
          if (value && !lifetime.signal.aborted) actions.connectAddress(value);
        })
        .catch((error) => {
          if (!lifetime.signal.aborted) globalStatus.set(String(error));
        });
    };
    const picker = new ListView<string>()
      .bindRows(
        computed(() =>
          hosts.get().map((host) => ({
            id: host.pubkey,
            label: host.name,
            detail: `${host.pubkey.slice(0, 12)}…`,
          })),
        ),
      )
      .empty("No desktops available")
      .onChange((pubkey) => {
        const host = hosts.get().find((item) => item.pubkey === pubkey);
        if (host) openTab(pubkey, undefined, host);
      })
      .grow()
      .minH(0);
    const connectButton = new Button()
      .look("tool")
      .icon("plus")
      .tooltip("Connect to desktop")
      .ariaLabel("Connect to desktop")
      .onClick(addHost);
    const controlButton = new Button()
      .look("tool")
      .icon("cursor-minimal")
      .tooltip("Request control")
      .ariaLabel("Request control")
      .enabled(false)
      .onClick(() => activeSurface()?.requestOrReleaseControl());
    const keyButton = new Button()
      .look("tool")
      .icon("text-box")
      .tooltip("Send key or shortcut")
      .ariaLabel("Send key or shortcut")
      .enabled(false)
      .onClick(() => activeSurface()?.sendKey());
    const displayMode = new Button()
      .look("tool")
      .icon("expand")
      .tooltip("Show remote desktop at actual size")
      .ariaLabel("Show remote desktop at actual size")
      .enabled(false)
      .onClick(() => activeSurface()?.toggleDisplay());
    const disconnectButton = new Button()
      .look("tool")
      .icon("logout")
      .tooltip("Disconnect")
      .ariaLabel("Disconnect")
      .enabled(false)
      .onClick(() => activeSurface()?.disconnect());
    const toolbarChanged = () => {
      const surface = activeSurface();
      const fitting = surface?.fitting !== false;
      controlButton
        .enabled(!!surface?.hasFrame)
        .selected(!!surface?.controlling)
        .tooltip(surface?.controlling ? "Release control" : "Request control")
        .ariaLabel(surface?.controlling ? "Release control" : "Request control");
      keyButton.enabled(!!surface?.controlling);
      displayMode
        .enabled(!!surface?.hasFrame)
        .icon(fitting ? "expand" : "monitor")
        .tooltip(fitting ? "Show remote desktop at actual size" : "Fit remote desktop to window")
        .ariaLabel(fitting ? "Show remote desktop at actual size" : "Fit remote desktop to window");
      disconnectButton.enabled(!!surface);
    };
    effect(() => {
      active.get();
      tabs.get();
      toolbarChanged();
    });
    const toolbar = new Toolbar()
      .child(connectButton)
      .child(new ToolbarSeparator())
      .child(controlButton)
      .child(keyButton)
      .child(new ToolbarSeparator())
      .child(displayMode)
      .child(new Spacer())
      .child(disconnectButton);
    const closeTab = (id: string, reason = "Disconnected") => {
      const tab = tabs.get().find((item) => item.id === id);
      if (!tab) return;
      tab.surface.dispose();
      tabs.set(tabs.get().filter((item) => item !== tab));
      if (tabs.get().length === 0) globalStatus.set(reason);
    };
    const documents = new DocumentLayout<ConnectionTab>()
      .grow()
      .minW(0)
      .minH(0)
      .bindTabs(tabs)
      .bindActiveTab(active)
      .onClose(closeTab)
      .emptyState(
        new EmptyState("Choose a desktop from the Desktops panel, or enter its key.", {
          variant: "padded-overlay",
        }),
      );
    documents.onPaneNeeded((id) => {
      const tab = tabs.get().find((item) => item.id === id);
      if (tab) documents.paneContent(id, tab.surface);
    });
    const dock = new DockLayout({
      persistKey: "remote-desktop.dock",
      defaultLayout: dockLayout(dockSplit("x", [dockTabs(["desktops"]), dockCenter()], [200, 1])),
    })
      .panel({ id: "desktops", title: "Desktops", icon: "monitor", minWidth: 170, content: picker })
      .floating()
      .center(documents)
      .grow()
      .minW(0)
      .minH(0);
    cx.window
      .fill()
      .flexCol()
      .boxBorder()
      .background(windowColor())
      .child(toolbar)
      .child(dock)
      .child(new StatusBar().child(status).child(new Spacer()).child(dock.panelsButton()));
    const offerHosts = (items: readonly RemoteHost[]) => {
      if (!directory) return;
      for (const tab of tabs.get()) {
        const host = items.find((candidate) => candidate.pubkey === tab.id);
        if (!host) continue;
        tab.title.set(host.name);
        tab.surface.connect(directory, host);
      }
    };
    const openTab = (pubkey: string, invite?: string, host?: RemoteHost) => {
      const existing = tabs.get().find((tab) => tab.id === pubkey);
      if (existing) return void active.set(pubkey);
      const tabStatus = signal("Waiting for this desktop to advertise on YoreNet…");
      const surface = new RemoteDesktopSurface(window, pubkey, invite)
        .onStatus((text) => tabStatus.set(text))
        .onClose((reason) => closeTab(pubkey, reason))
        .onChange(toolbarChanged)
        .onControlLost(() => {
          if (active.get() === pubkey) controlButton.focus();
        });
      const tab: ConnectionTab = {
        id: pubkey,
        title: signal(host?.name ?? `Key ${pubkey.slice(0, 8)}…`),
        status: tabStatus,
        icon: "monitor",
        closable: true,
        surface,
      };
      tabs.set([...tabs.get(), tab]);
      active.set(pubkey);
      if (directory) {
        const available = host ?? hosts.get().find((candidate) => candidate.pubkey === pubkey);
        if (available) surface.connect(directory, available);
      }
    };
    return {
      root: cx.window,
      setDirectory: (value: RemoteDesktopDirectory) => {
        directory = value;
        offerHosts(hosts.get());
      },
      setHosts: (items: readonly RemoteHost[]) => {
        hosts.set(items);
        offerHosts(items);
      },
      setStatus: (text: string) => {
        const tab = tabs.get().find((item) => item.id === active.get());
        if (tab) tab.status.set(text);
        else globalStatus.set(text);
      },
      openTab,
    };
  });
}
