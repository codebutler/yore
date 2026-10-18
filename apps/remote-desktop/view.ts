import {
  Box,
  Button,
  Canvas,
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
  windowColor as bgWindow,
  hexColor as hex,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { DocumentLayout, type DocumentLayoutTab } from "../../sdk/gui/document-layout.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { blitCanvasPixels } from "../../sdk/gui/canvas-surface.ts";
import { promptDialog } from "../../sdk/system/dialog.ts";
import type {
  DesktopKeySample,
  DesktopPointerSample,
  DesktopWheelSample,
  RemoteFrame,
  RemoteHost,
} from "../../sdk/net/remote-desktop.ts";
import { remotePoint } from "./geometry.ts";
import { remoteKeyChord } from "./key-chord.ts";

export interface RemoteDesktopView {
  setHosts(hosts: readonly RemoteHost[]): void;
  setStatus(text: string): void;
  openTab(id: string, title: string, actions: SessionActions): void;
  focusTab(id: string): void;
  titleTab(id: string, title: string): void;
  closeTab(id: string, reason?: string): void;
  showFrame(id: string, frame: RemoteFrame): void;
  setTabStatus(id: string, text: string): void;
  setControl(id: string, control: boolean): void;
  dispose(): void;
}

interface SessionActions {
  disconnect(): void;
  requestControl(): void;
  releaseControl(): void;
  pointer(sample: DesktopPointerSample): void;
  wheel(sample: DesktopWheelSample): void;
  key(sample: DesktopKeySample): void;
  text(value: string): void;
  preedit(text: string, start: number, length: number): void;
  cancelComposition(): void;
}

interface SessionPane {
  readonly root: Box;
  readonly hasFrame: boolean;
  readonly controlling: boolean;
  readonly fitting: boolean;
  requestOrReleaseControl(): void;
  sendKey(): void;
  toggleDisplay(): void;
  disconnect(): void;
  showFrame(frame: RemoteFrame): void;
  setStatus(text: string): void;
  setControl(control: boolean): void;
  dispose(): void;
}

function buildSessionPane(
  window: Window,
  actions: SessionActions,
  reportStatus: (text: string) => void,
  toolbarChanged: () => void,
  focusControlButton: () => void,
): SessionPane {
  const promptLifetime = new AbortController();
  let currentFrame: RemoteFrame | null = null;
  let control = false;
  let fit = true;
  const heldPointers = new Map<number, { id: number; last: { x: number; y: number } }>();
  const screen = new Canvas()
    .backing(1, 1)
    .tabIndex(0)
    .ariaLabel("Remote desktop screen")
    .wFull()
    .hFull()
    .objectFit("contain")
    .background(hex("#000"))
    .imageRendering("auto");
  screen.onPointer((event) => {
    if (!control || !currentFrame || event.phase === "enter" || event.phase === "leave") return;
    const held = heldPointers.get(event.pointerId);
    const point = remotePoint(
      event.clientX,
      event.clientY,
      event.bounds,
      {
        width: currentFrame.pixels.width,
        height: currentFrame.pixels.height,
        logicalWidth: currentFrame.logicalWidth,
        logicalHeight: currentFrame.logicalHeight,
      },
      !!held,
    );
    if (!point && !held) return;
    // Hover has its own route so a second local pointer cannot move an
    // established remote drag while another device holds button 1.
    let id = held?.id ?? 0;
    if (event.phase === "down") {
      if (!point || held) return;
      const inUse = new Set(Array.from(heldPointers.values(), (pointer) => pointer.id));
      const available = Array.from({ length: 16 }, (_, index) => index + 1).find(
        (candidate) => !inUse.has(candidate),
      );
      if (!available) return;
      id = available;
      heldPointers.set(event.pointerId, { id, last: point });
      screen.focus();
    } else if (held && point) held.last = point;
    actions.pointer({
      type: event.phase,
      x: (point ?? held!.last).x,
      y: (point ?? held!.last).y,
      pointerId: id,
      // Browser hover moves report -1 for no changed button. Keep the
      // optional protocol field absent, as the local desktop adapters do.
      ...(event.button >= 0 ? { button: event.button } : {}),
      buttons: event.phase === "cancel" ? 0 : event.buttons,
      pointerType: event.pointerType,
      primary: event.primary,
      pressure: event.pressure,
      movementX: event.movementX,
      movementY: event.movementY,
      modifiers: event.modifiers,
    });
    if (event.phase === "up" || event.phase === "cancel") heldPointers.delete(event.pointerId);
    return { type: "prevent-default" };
  });
  screen.onWheel((event) => {
    if (!control || !currentFrame) return;
    const point = remotePoint(event.clientX, event.clientY, event.bounds, {
      width: currentFrame.pixels.width,
      height: currentFrame.pixels.height,
      logicalWidth: currentFrame.logicalWidth,
      logicalHeight: currentFrame.logicalHeight,
    });
    if (!point) return;
    actions.wheel({
      ...point,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      unit: event.unit,
      lineStep: 16,
      modifiers: event.modifiers,
    });
    return { type: "prevent-default" };
  });
  screen.onKeyStroke((event) => {
    if (!control) return;
    if (event.kind === "down" && event.key === "Escape" && !event.composing) {
      focusControlButton();
      return { type: "consume" };
    }
    actions.key({
      kind: event.kind,
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      location: event.location,
      repeat: event.repeat,
      composing: event.composing,
      modifiers: { shift: event.shift, alt: event.alt, ctrl: event.ctrl, meta: event.meta },
    });
    return { type: "consume" };
  });
  screen.onTextInput((input) => {
    if (!control) return;
    if (input.type === "text") actions.text(input.text);
    else if (input.type === "preedit") {
      if (input.text) actions.preedit(input.text, input.start, input.length);
      else actions.cancelComposition();
    } else actions.cancelComposition();
  });
  screen.onRightClick(() => ({ type: "prevent-default" }));
  const root = new Box()
    .fill()
    .flexCol()
    .background(bgWindow())
    .child(
      new Box().grow().minW(0).minH(0).relative().scroll().background(hex("#000")).child(screen),
    );
  return {
    root,
    get hasFrame() {
      return currentFrame !== null;
    },
    get controlling() {
      return control;
    },
    get fitting() {
      return fit;
    },
    requestOrReleaseControl: () => {
      if (control) actions.releaseControl();
      else actions.requestControl();
    },
    sendKey: () => {
      if (!control) return;
      void promptDialog("Key or chord (for example Escape or Ctrl+Shift+P):", {
        title: "Send remote key",
        okLabel: "Send key",
        parent: window,
        signal: promptLifetime.signal,
      })
        .then((value) => {
          if (!value || !control || promptLifetime.signal.aborted) return;
          const sequence = remoteKeyChord(value);
          if (!sequence) {
            reportStatus("Unknown key or chord");
            return;
          }
          for (const key of sequence) actions.key(key);
          screen.focus();
        })
        .catch((error) => {
          if (!promptLifetime.signal.aborted) reportStatus(String(error));
        });
    },
    toggleDisplay: () => {
      if (!currentFrame) return;
      fit = !fit;
      if (fit) screen.wFull().hFull().objectFit("contain");
      else screen.w(currentFrame.pixels.width).h(currentFrame.pixels.height).objectFit("fill");
      toolbarChanged();
    },
    disconnect: actions.disconnect,
    setStatus: reportStatus,
    showFrame: (frame: RemoteFrame) => {
      currentFrame = frame;
      toolbarChanged();
      screen.backing(frame.pixels.width, frame.pixels.height);
      if (!fit) screen.w(frame.pixels.width).h(frame.pixels.height);
      blitCanvasPixels(screen, frame.pixels, 0, 0);
      const streamSize =
        frame.pixels.width === frame.logicalWidth && frame.pixels.height === frame.logicalHeight
          ? ""
          : ` · stream ${frame.pixels.width} × ${frame.pixels.height}`;
      reportStatus(
        `${control ? "Controlling" : "Viewing"} · ${frame.logicalWidth} × ${frame.logicalHeight}${streamSize} · frame ${frame.number}`,
      );
    },
    setControl: (value: boolean) => {
      if (control && !value) focusControlButton();
      control = value;
      if (!value) heldPointers.clear();
      toolbarChanged();
      reportStatus(value ? "Controlling remote desktop" : "Viewing remote desktop");
    },
    dispose: () => promptLifetime.abort(),
  };
}

interface ConnectionTab extends DocumentLayoutTab {
  readonly id: string;
  readonly title: ReturnType<typeof signal<string>>;
  readonly status: ReturnType<typeof signal<string>>;
  readonly pane: SessionPane;
}

export function buildRemoteDesktopView(
  window: Window,
  actions: {
    connect(host: RemoteHost): void;
    connectAddress(value: string): boolean;
    closeTab(id: string): void;
  },
): RemoteDesktopView {
  const view = mountView(window, (cx: ViewCx) => {
    const hosts = signal<readonly RemoteHost[]>([]);
    const tabs = signal<readonly ConnectionTab[]>([]);
    const active = signal<string | null>(null);
    const globalStatus = signal("Looking for Yore desktops…");
    const activePane = () => tabs.get().find((tab) => tab.id === active.get())?.pane;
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
        if (host) actions.connect(host);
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
      .onClick(() => activePane()?.requestOrReleaseControl());
    const keyButton = new Button()
      .look("tool")
      .icon("text-box")
      .tooltip("Send key or shortcut")
      .ariaLabel("Send key or shortcut")
      .enabled(false)
      .onClick(() => activePane()?.sendKey());
    const displayMode = new Button()
      .look("tool")
      .icon("expand")
      .tooltip("Show remote desktop at actual size")
      .ariaLabel("Show remote desktop at actual size")
      .enabled(false)
      .onClick(() => activePane()?.toggleDisplay());
    const disconnectButton = new Button()
      .look("tool")
      .icon("logout")
      .tooltip("Disconnect")
      .ariaLabel("Disconnect")
      .enabled(false)
      .onClick(() => activePane()?.disconnect());
    const toolbarChanged = () => {
      const pane = activePane();
      const fitting = pane?.fitting !== false;
      controlButton
        .enabled(!!pane?.hasFrame)
        .selected(!!pane?.controlling)
        .tooltip(pane?.controlling ? "Release control" : "Request control")
        .ariaLabel(pane?.controlling ? "Release control" : "Request control");
      keyButton.enabled(!!pane?.controlling);
      displayMode
        .enabled(!!pane?.hasFrame)
        .icon(fitting ? "expand" : "monitor")
        .tooltip(fitting ? "Show remote desktop at actual size" : "Fit remote desktop to window")
        .ariaLabel(fitting ? "Show remote desktop at actual size" : "Fit remote desktop to window");
      disconnectButton.enabled(!!pane);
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
    const documents = new DocumentLayout<ConnectionTab>()
      .grow()
      .minW(0)
      .minH(0)
      .bindTabs(tabs)
      .bindActiveTab(active)
      .onClose(actions.closeTab)
      .emptyState(
        new EmptyState("Choose a desktop from the Desktops panel, or enter its key.", {
          variant: "padded-overlay",
        }),
      );
    documents.onPaneNeeded((id) => {
      const tab = tabs.get().find((item) => item.id === id);
      if (tab) documents.paneContent(id, tab.pane.root);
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
      .background(bgWindow())
      .child(toolbar)
      .child(dock)
      .child(new StatusBar().child(status).child(new Spacer()).child(dock.panelsButton()));
    const pane = (id: string) => tabs.get().find((tab) => tab.id === id)?.pane;
    return {
      root: cx.window,
      setHosts: (items: readonly RemoteHost[]) => hosts.set(items),
      setStatus: (text: string) => {
        const tab = tabs.get().find((item) => item.id === active.get());
        if (tab) tab.status.set(text);
        else globalStatus.set(text);
      },
      openTab: (id: string, title: string, sessionActions: SessionActions) => {
        const existing = tabs.get().find((tab) => tab.id === id);
        if (existing) {
          active.set(id);
          return;
        }
        const tabStatus = signal("Looking for Yore desktops…");
        const tab: ConnectionTab = {
          id,
          title: signal(title),
          status: tabStatus,
          icon: "monitor",
          closable: true,
          pane: buildSessionPane(
            window,
            sessionActions,
            (text) => tabStatus.set(text),
            toolbarChanged,
            () => {
              if (active.get() === id) controlButton.focus();
            },
          ),
        };
        tabs.set([...tabs.get(), tab]);
        active.set(id);
      },
      focusTab: (id: string) => active.set(id),
      titleTab: (id: string, title: string) => {
        const tab = tabs.get().find((item) => item.id === id);
        tab?.title.set(title);
      },
      closeTab: (id: string, reason = "Disconnected") => {
        const tab = tabs.get().find((item) => item.id === id);
        if (!tab) return;
        tab.pane.dispose();
        tabs.set(tabs.get().filter((item) => item !== tab));
        if (tabs.get().length === 0) globalStatus.set(reason);
      },
      showFrame: (id: string, frame: RemoteFrame) => pane(id)?.showFrame(frame),
      setTabStatus: (id: string, text: string) => pane(id)?.setStatus(text),
      setControl: (id: string, value: boolean) => pane(id)?.setControl(value),
    };
  });
  return view;
}
