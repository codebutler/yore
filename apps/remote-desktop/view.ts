import {
  Box,
  Button,
  Canvas,
  Input,
  StatusBar,
  Text,
  Toolbar,
  each,
  signal,
  foregroundColor as fg,
  windowColor as bgWindow,
  hexColor as hex,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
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
  showFrame(frame: RemoteFrame): void;
  clearFrame(): void;
  setControl(control: boolean): void;
  dispose(): void;
}

export function buildRemoteDesktopView(
  window: Window,
  actions: {
    connect(host: RemoteHost, invite?: string): void;
    disconnect(): void;
    requestControl(): void;
    releaseControl(): void;
    pointer(sample: DesktopPointerSample): void;
    wheel(sample: DesktopWheelSample): void;
    key(sample: DesktopKeySample): void;
    text(value: string): void;
    preedit(text: string, start: number, length: number): void;
    cancelComposition(): void;
  },
): RemoteDesktopView {
  const promptLifetime = new AbortController();
  const view = mountView(window, (cx: ViewCx) => {
    let currentFrame: RemoteFrame | null = null;
    let control = false;
    let fit = true;
    const heldPointers = new Map<number, { id: number; last: { x: number; y: number } }>();
    const hosts = signal<readonly RemoteHost[]>([]);
    const status = new Text().style("inline").text("Looking for Yore desktops…");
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
        controlButton.focus();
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
    const displayMode = new Button("1:1").look("tool");
    displayMode.onClick(() => {
      fit = !fit;
      displayMode.text(fit ? "1:1" : "Fit");
      if (fit) screen.wFull().hFull().objectFit("contain");
      else if (currentFrame)
        screen.w(currentFrame.pixels.width).h(currentFrame.pixels.height).objectFit("fill");
    });
    const rows = each(
      hosts,
      (host) =>
        new Button(host.name)
          .tooltip(`Connect to ${host.name} (${host.pubkey.slice(0, 12)}…)`)
          .onClick(() => actions.connect(host)),
      new Box().flexCol().gap(5),
    );
    const textInput = new Input()
      .placeholder("Text to send")
      .ariaLabel("Text to send to remote desktop")
      .w(160)
      .flexNone();
    const sendText = () => {
      const value = textInput.getValue();
      if (!control || !value) return;
      actions.text(value);
      textInput.value("");
    };
    textInput.onEnter(sendText);
    const controlButton = new Button("Request control")
      .look("tool")
      .onClick(() => (control ? actions.releaseControl() : actions.requestControl()));
    const toolbar = new Toolbar()
      .child(new Text().style("inline").text("YoreNet desktops"))
      .child(controlButton)
      .child(
        new Button("Send key…").look("tool").onClick(() => {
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
                status.text("Unknown key or chord");
                return;
              }
              for (const key of sequence) actions.key(key);
              screen.focus();
            })
            .catch((error) => {
              if (!promptLifetime.signal.aborted) status.text(String(error));
            });
        }),
      )
      .child(displayMode)
      .child(textInput)
      .child(new Button("Send text").look("tool").onClick(sendText))
      .child(new Button("Disconnect").look("tool").onClick(actions.disconnect));
    cx.window
      .fill()
      .flexCol()
      .boxBorder()
      .background(bgWindow())
      .child(toolbar)
      .child(
        new Box()
          .flexRow()
          .items("stretch")
          .grow()
          .minH(0)
          .child(
            new Box()
              .flexCol()
              .w(190)
              .padX(8)
              .padY(8)
              .gap(8)
              .borderRight(fg(0.25))
              .child(new Text().style("section").text("Available"))
              .child(rows),
          )
          .child(
            new Box()
              .grow()
              .minW(0)
              .minH(0)
              .relative()
              .scroll()
              .background(hex("#000"))
              .child(screen),
          ),
      )
      .child(new StatusBar().child(status));
    return {
      root: cx.window,
      setHosts: (items: readonly RemoteHost[]) => hosts.set(items),
      setStatus: (text: string) => {
        status.text(text);
      },
      showFrame: (frame: RemoteFrame) => {
        currentFrame = frame;
        screen.backing(frame.pixels.width, frame.pixels.height);
        if (!fit) screen.w(frame.pixels.width).h(frame.pixels.height);
        blitCanvasPixels(screen, frame.pixels, 0, 0);
        const streamSize =
          frame.pixels.width === frame.logicalWidth && frame.pixels.height === frame.logicalHeight
            ? ""
            : ` · stream ${frame.pixels.width} × ${frame.pixels.height}`;
        status.text(
          `${control ? "Controlling" : "Viewing"} · ${frame.logicalWidth} × ${frame.logicalHeight}${streamSize} · frame ${frame.number}`,
        );
      },
      clearFrame: () => {
        currentFrame = null;
        heldPointers.clear();
        screen.backing(1, 1);
        blitCanvasPixels(screen, { width: 1, height: 1, data: new Uint8ClampedArray(4) }, 0, 0);
        if (!fit) screen.w(1).h(1);
      },
      setControl: (value: boolean) => {
        if (control && !value) controlButton.focus();
        control = value;
        if (!value) heldPointers.clear();
        controlButton.text(value ? "Release control" : "Request control");
        status.text(value ? "Controlling remote desktop" : "Viewing remote desktop");
      },
    };
  });
  return {
    ...view,
    dispose() {
      promptLifetime.abort();
      view.dispose();
    },
  };
}
