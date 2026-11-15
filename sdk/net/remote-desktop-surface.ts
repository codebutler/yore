/** A complete Remote Desktop viewer session in one retained widget. */
import { Widget, Box, Canvas, effect, windowColor, type Window } from "../gui/toolkit.ts";
import { blitCanvasPixels } from "../gui/canvas-surface.ts";
import { promptDialog } from "../system/dialog.ts";
import { isPageHidden, onPageHide, onVisibilityChange } from "../system/host-lifecycle.ts";
import {
  type RemoteDesktopConnection,
  type RemoteDesktopDirectory,
  type RemoteFrame,
  type RemoteHost,
} from "./remote-desktop.ts";
import { acquireRemoteDesktopDirectory } from "./remote-desktop-directory.ts";
import { remotePoint } from "./remote-desktop/internal/geometry.ts";
import { remoteKeyChord } from "./remote-desktop/internal/key-chord.ts";

/**
 * Displays and controls one Yore desktop. Given only its pinned host key,
 * this widget discovers the verified advertisement and owns approval,
 * transport, input, frames, control leases, and disposal for that session.
 */
export class RemoteDesktopSurface extends Widget {
  readonly #window: Window;
  readonly #pubkey: string;
  readonly #invite?: string;
  readonly #acquireDirectory: typeof acquireRemoteDesktopDirectory;
  readonly #screen: Canvas;
  readonly #promptLifetime = new AbortController();
  readonly #heldPointers = new Map<number, { id: number; last: { x: number; y: number } }>();
  readonly #statusHandlers = new Set<(text: string) => void>();
  readonly #closeHandlers = new Set<(reason: string) => void>();
  readonly #changeHandlers = new Set<() => void>();
  readonly #controlLostHandlers = new Set<() => void>();
  #connection: RemoteDesktopConnection | null = null;
  #releaseDirectory: (() => void) | null = null;
  #stopHosts: (() => void) | null = null;
  #openingDirectory = false;
  #pendingRequest: AbortController | null = null;
  #frame: RemoteFrame | null = null;
  #status = "Waiting for this desktop to advertise on YoreNet…";
  #connecting = false;
  #control = false;
  #fit = true;
  #closed = false;

  constructor(
    ownerWindow: Window,
    pubkey: string,
    invite?: string,
    acquireDirectory: typeof acquireRemoteDesktopDirectory = acquireRemoteDesktopDirectory,
  ) {
    super("box");
    this.#window = ownerWindow;
    this.#pubkey = pubkey;
    this.#invite = invite;
    this.#acquireDirectory = acquireDirectory;
    const screen = (this.#screen = new Canvas()
      .backing(1, 1)
      .tabIndex(0)
      .ariaLabel("Remote desktop screen")
      .wFull()
      .hFull()
      .objectFit("contain")
      .background(windowColor())
      .imageRendering("auto"));
    this.fill()
      .flexCol()
      .background(windowColor())
      .child(
        new Box()
          .grow()
          .minW(0)
          .minH(0)
          .relative()
          .scroll()
          .background(windowColor())
          .child(screen),
      );
    this.#bindInput();
    this.own(
      onVisibilityChange((hidden) => {
        if (hidden) this.releaseControl();
      }),
    );
    this.own(
      onPageHide(() => {
        this.releaseControl();
      }),
    );
    this.own(
      effect(() => {
        if (ownerWindow.isSuspended()) this.releaseControl();
      }),
    );
    this.own(() => {
      this.#stop("Disconnected", false);
    });
  }

  get pubkey(): string {
    return this.#pubkey;
  }

  get hasFrame(): boolean {
    return this.#frame !== null;
  }

  get controlling(): boolean {
    return this.#control;
  }

  get fitting(): boolean {
    return this.#fit;
  }

  onStatus(handler: (text: string) => void): this {
    this.#statusHandlers.add(handler);
    handler(this.#status);
    return this;
  }

  onClose(handler: (reason: string) => void): this {
    this.#closeHandlers.add(handler);
    return this;
  }

  onChange(handler: () => void): this {
    this.#changeHandlers.add(handler);
    return this;
  }

  onControlLost(handler: () => void): this {
    this.#controlLostHandlers.add(handler);
    return this;
  }

  #reportStatus(text: string): void {
    this.#status = text;
    for (const handler of this.#statusHandlers) handler(text);
  }

  #changed(): void {
    for (const handler of this.#changeHandlers) handler();
  }

  /** Finds the pinned host and requests its approval. Safe to call more than once. */
  connect(): void {
    if (this.#closed || this.#openingDirectory || this.#releaseDirectory) return;
    this.#openingDirectory = true;
    this.#reportStatus("Looking for this desktop on YoreNet…");
    void this.#acquireDirectory()
      .then((lease) => {
        const { directory } = lease;
        const release: () => unknown = lease.release.bind(lease);
        if (this.#closed) return release();
        this.#releaseDirectory = release;
        this.#stopHosts = directory.onHosts((hosts) => {
          const host = hosts.find((candidate) => candidate.pubkey === this.#pubkey);
          if (host) this.#connectHost(directory, host);
        });
        return undefined;
      })
      .catch((error: unknown) => {
        if (!this.#closed) this.#stop(error instanceof Error ? error.message : String(error), true);
      })
      .finally(() => {
        this.#openingDirectory = false;
      });
  }

  #connectHost(directory: RemoteDesktopDirectory, host: RemoteHost): void {
    if (this.#closed || this.#connecting || this.#connection) return;
    this.#connecting = true;
    const request = new AbortController();
    this.#pendingRequest = request;
    this.#reportStatus(`Asking ${host.name} to share…`);
    void directory
      .connect(
        host,
        (frame) => {
          if (!this.#closed) this.#showFrame(frame);
        },
        (reason) => {
          if (!this.#closed) this.#stop(reason, true);
        },
        (control) => {
          if (this.#closed) return;
          if (control && this.#suspended()) {
            this.#connection?.releaseControl();
            return;
          }
          this.#setControl(control);
        },
        this.#invite,
        request.signal,
      )
      .then((connection) => {
        if (this.#closed) connection.close();
        else {
          this.#connection = connection;
          if (this.#suspended()) connection.releaseControl();
          if (!this.#frame) this.#reportStatus(`Waiting for ${host.name}'s desktop frame…`);
        }
      })
      .catch((error: unknown) => {
        if (!this.#closed) this.#stop(error instanceof Error ? error.message : String(error), true);
      })
      .finally(() => {
        if (this.#pendingRequest === request) this.#pendingRequest = null;
        this.#connecting = false;
      });
  }

  #suspended(): boolean {
    return this.#window.isSuspended() || isPageHidden();
  }

  requestOrReleaseControl(): void {
    if (this.#control) {
      this.releaseControl();
      return;
    }
    if (this.#suspended()) return;
    if (this.#connection?.requestControl())
      this.#reportStatus("Waiting for host to approve control…");
  }

  releaseControl(): void {
    this.#connection?.releaseControl();
  }

  sendKey(): void {
    if (!this.#control) return;
    void promptDialog("Key or chord (for example Escape or Ctrl+Shift+P):", {
      title: "Send remote key",
      okLabel: "Send key",
      parent: this.#window,
      signal: this.#promptLifetime.signal,
    })
      .then((value) => {
        if (!value || !this.#control || this.#promptLifetime.signal.aborted) return;
        const sequence = remoteKeyChord(value);
        if (!sequence) {
          this.#reportStatus("Unknown key or chord");
          return;
        }
        for (const key of sequence) this.#connection?.key(key);
        this.#screen.focus();
      })
      .catch((error: unknown) => {
        if (!this.#promptLifetime.signal.aborted) this.#reportStatus(String(error));
      });
  }

  toggleDisplay(): void {
    const frame = this.#frame;
    if (!frame) return;
    this.#fit = !this.#fit;
    if (this.#fit) this.#screen.wFull().hFull().objectFit("contain");
    else this.#screen.w(frame.pixels.width).h(frame.pixels.height).objectFit("fill");
    this.#changed();
  }

  disconnect(): void {
    this.#stop("Disconnected", true);
  }

  #stop(reason: string, notify: boolean): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#pendingRequest?.abort();
    this.#pendingRequest = null;
    this.#promptLifetime.abort();
    this.#connection?.close();
    this.#connection = null;
    this.#stopHosts?.();
    this.#stopHosts = null;
    this.#releaseDirectory?.();
    this.#releaseDirectory = null;
    this.#frame = null;
    this.#control = false;
    this.#heldPointers.clear();
    this.#changed();
    if (notify) for (const handler of this.#closeHandlers) handler(reason);
  }

  #showFrame(frame: RemoteFrame): void {
    this.#frame = frame;
    this.#screen.backing(frame.pixels.width, frame.pixels.height);
    if (!this.#fit) this.#screen.w(frame.pixels.width).h(frame.pixels.height);
    blitCanvasPixels(this.#screen, frame.pixels, 0, 0);
    this.#changed();
    const streamSize =
      frame.pixels.width === frame.logicalWidth && frame.pixels.height === frame.logicalHeight
        ? ""
        : ` · stream ${String(frame.pixels.width)} × ${String(frame.pixels.height)}`;
    this.#reportStatus(
      `${this.#control ? "Controlling" : "Viewing"} · ${String(frame.logicalWidth)} × ${String(frame.logicalHeight)}${streamSize} · frame ${String(frame.number)}`,
    );
  }

  #setControl(value: boolean): void {
    if (this.#control && !value) for (const handler of this.#controlLostHandlers) handler();
    this.#control = value;
    if (!value) this.#heldPointers.clear();
    this.#changed();
    this.#reportStatus(value ? "Controlling remote desktop" : "Viewing remote desktop");
  }

  #bindInput(): void {
    const screen = this.#screen;
    screen.onPointer((event) => {
      const frame = this.#frame;
      if (!this.#control || !frame || event.phase === "enter" || event.phase === "leave") return;
      const held = this.#heldPointers.get(event.pointerId);
      const point = remotePoint(
        event.clientX,
        event.clientY,
        event.bounds,
        {
          width: frame.pixels.width,
          height: frame.pixels.height,
          logicalWidth: frame.logicalWidth,
          logicalHeight: frame.logicalHeight,
        },
        !!held,
      );
      if (!point && !held) return;
      // Hover is separate so another local pointer cannot move a remote drag.
      let id = held?.id ?? 0;
      if (event.phase === "down") {
        if (!point || held) return;
        const inUse = new Set(Array.from(this.#heldPointers.values(), (pointer) => pointer.id));
        const available = Array.from({ length: 16 }, (_, index) => index + 1).find(
          (candidate) => !inUse.has(candidate),
        );
        if (!available) return;
        id = available;
        this.#heldPointers.set(event.pointerId, { id, last: point });
        screen.focus();
      } else if (held && point) held.last = point;
      const position = point ?? held?.last;
      if (!position) return;
      this.#connection?.pointer({
        type: event.phase,
        x: position.x,
        y: position.y,
        pointerId: id,
        // Browser hover reports -1 for no changed button.
        ...(event.button >= 0 ? { button: event.button } : {}),
        buttons: event.phase === "cancel" ? 0 : event.buttons,
        pointerType: event.pointerType,
        primary: event.primary,
        pressure: event.pressure,
        movementX: event.movementX,
        movementY: event.movementY,
        modifiers: event.modifiers,
      });
      if (event.phase === "up" || event.phase === "cancel")
        this.#heldPointers.delete(event.pointerId);
      return { type: "prevent-default" };
    });
    screen.onWheel((event) => {
      const frame = this.#frame;
      if (!this.#control || !frame) return;
      const point = remotePoint(event.clientX, event.clientY, event.bounds, {
        width: frame.pixels.width,
        height: frame.pixels.height,
        logicalWidth: frame.logicalWidth,
        logicalHeight: frame.logicalHeight,
      });
      if (!point) return;
      this.#connection?.wheel({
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
      if (!this.#control) return;
      if (event.kind === "down" && event.key === "Escape" && !event.composing) {
        for (const handler of this.#controlLostHandlers) handler();
        return { type: "consume" };
      }
      this.#connection?.key({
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
      if (!this.#control) return;
      if (input.type === "text") this.#connection?.text(input.text);
      else if (input.type === "preedit") {
        if (input.text) this.#connection?.preedit(input.text, input.start, input.length);
        else this.#connection?.cancelComposition();
      } else this.#connection?.cancelComposition();
    });
    screen.onRightClick(() => ({ type: "prevent-default" }));
  }
}
