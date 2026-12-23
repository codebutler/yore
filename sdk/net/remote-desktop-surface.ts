/** A complete Remote Desktop viewer session in one retained widget. */
import { errorText } from "../std/errors.ts";
import {
  Widget,
  Box,
  Button,
  Canvas,
  Text,
  effect,
  windowColor,
  type Window,
} from "../gui/toolkit.ts";
import { blitCanvasPixels } from "../gui/canvas-surface.ts";
import type { KeyStrokeSample } from "../gui/internal/widgets/widget.ts";
import { windowSystem } from "../gui/internal/window-system.ts";
import { chordMatches, formatShortcut, parseChord } from "../gui/shortcuts.ts";
import { createUntappedPcmStream, type PcmStream } from "../platform/audio.ts";
import {
  getClipboardText,
  readSystemClipboard,
  writeSystemClipboardRaw,
} from "../system/clipboard.ts";
import { promptDialog } from "../system/dialog.ts";
import { isPageHidden, onPageHide, onVisibilityChange } from "../system/host-lifecycle.ts";
import { UNPROVEN } from "../system/yorenet/internal/peer-proof.ts";
import {
  type HostCaps,
  type HostWaits,
  type RemoteAudioFrame,
  type RemoteDesktopConnection,
  type RemoteDesktopDirectory,
  type RemoteFrame,
  type RemoteHost,
} from "./remote-desktop.ts";
import { acquireRemoteDesktopDirectory } from "./remote-desktop-directory.ts";
import { remotePoint } from "./remote-desktop/internal/geometry.ts";
import { remoteKeyChord } from "./remote-desktop/internal/key-chord.ts";

/** Leaves the picture. The one chord that is never sent as it is pressed: with
 *  every other key, Escape and Tab included, going to the host, the keyboard
 *  alone could not get out. */
const LEAVE_CHORD = "ctrl+alt+home";
const leaveChord = parseChord(LEAVE_CHORD);

/** A key pressed this soon after the host's question came up was not meant for it. */
const NOTICE_DELAY = 1000;

type ScreenKey = Omit<KeyStrokeSample, "inLocalControl">;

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
  /** Where the picture would be, while the host asks its user something that
   *  is not shown. */
  readonly #waiting: Box;
  readonly #waitingText = new Text("").textAlign("center").maxW(320);
  readonly #waitingCancel = new Button("Cancel").hidden();
  #waits: HostWaits | null = null;
  /** When the question that may be cancelled came up here. */
  #waitsSince = 0;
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
  #hostCaps: HostCaps | null = null;
  #status = "Waiting for this desktop to advertise on YoreNet…";
  #connecting = false;
  #control = false;
  /** Control was asked for, and is not answered yet. */
  #asking = false;
  #fit = true;
  #pointerLocked = false;
  #screenFocused = false;
  /** Gives the keyboard back; set while the picture has it. */
  #returnKeyboard: (() => void) | null = null;
  /** The keys whose press was sent and whose release was not yet. */
  readonly #heldKeys = new Map<string, ScreenKey>();
  #lastHostPoint: { x: number; y: number } = { x: 0, y: 0 };
  #clipboardSync = false;
  #audioEnabled = false;
  #audioStream: PcmStream | null = null;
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
    this.#waiting = new Box()
      .inset(0)
      .flexCol()
      .items("center")
      .justify("center")
      .gap(12)
      .padding(20)
      .background(windowColor())
      .child(this.#waitingText)
      .child(this.#waitingCancel)
      .hidden();
    this.#waitingCancel.onClick(() => {
      this.#cancelQuestion();
    });
    this.fill()
      .flexCol()
      .background(windowColor())
      .child(
        new Box()
          .grow()
          .minW(0)
          .minH(0)
          .relative()
          .background(windowColor())
          .child(
            new Box()
              .fill()
              .minW(0)
              .minH(0)
              .relative()
              .scroll()
              .background(windowColor())
              .child(screen),
          )
          .child(this.#waiting),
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

  get pointerLocked(): boolean {
    return this.#pointerLocked;
  }

  get viewerCount(): number {
    return this.#hostCaps?.viewers ?? (this.#frame ? 1 : 0);
  }

  get canSendClipboard(): boolean {
    const mode = this.#hostCaps?.clipboard ?? "off";
    return this.#control && (mode === "client-to-host" || mode === "bidirectional");
  }

  get canReceiveClipboard(): boolean {
    const mode = this.#hostCaps?.clipboard ?? "off";
    return mode === "host-to-client" || mode === "bidirectional";
  }

  get clipboardSync(): boolean {
    return this.#clipboardSync;
  }

  get canResizeHost(): boolean {
    return this.#control && this.#hostCaps?.resize === true;
  }

  get canStreamAudio(): boolean {
    return this.#hostCaps?.audio === true;
  }

  get audioEnabled(): boolean {
    return this.#audioEnabled;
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
          if (!host) return;
          if (!host.unproven) this.#connectHost(directory, host);
          // It may prove its key yet: an update, or a reload.
          else if (!this.#connection && !this.#connecting)
            this.#reportStatus(UNPROVEN[host.unproven].reason);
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
        {
          onCapabilities: (caps) => {
            if (this.#closed) return;
            this.#hostCaps = caps;
            if (!caps.audio) this.#closeAudioStream();
            this.#changed();
          },
          onClipboard: (text) => {
            if (this.#closed || !this.#clipboardSync) return;
            void writeSystemClipboardRaw(text).catch(() => {});
          },
          onResizeResult: (result) => {
            if (this.#closed || result.accepted) return;
            const reason =
              result.reason === "denied"
                ? "Host declined display resize"
                : result.reason === "rate-limited"
                  ? "Display resize rate-limited"
                  : "Host does not support virtual display resize";
            this.#reportStatus(reason);
          },
          onPointerLockRequest: (locked) => {
            if (this.#closed) return;
            if (locked && this.#control) {
              this.#requestScreenPointerLock();
            } else if (!locked && this.#pointerLocked) {
              this.#exitScreenPointerLock();
            }
          },
          onWaits: (waits) => {
            if (!this.#closed) this.#showWaits(waits);
          },
          onAudio: (frame) => {
            this.#playRemoteAudio(frame);
          },
        },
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

  #cancelQuestion(): void {
    const question = this.#waits?.question;
    if (!question || !this.#control || !this.#connection?.dismiss(question)) return;
    // Whoever sits there may have answered it meanwhile.
    this.#waitingCancel.enabled(false);
  }

  #showWaits(waits: HostWaits): void {
    if (waits.question !== (this.#waits?.question ?? null)) this.#waitsSince = performance.now();
    this.#waits = waits.waits ? waits : null;
    this.#waiting.hidden(!waits.waits);
    // A desktop drawn by a compositor puts a canvas above what lies over it.
    this.#screen.opacity(waits.waits ? 0 : 1);
    if (!waits.waits) return;
    const password = waits.question !== null;
    this.#waitingText.text(
      waits.refused
        ? "Somebody is using that computer: the question is theirs to answer."
        : password
          ? "This computer is asking for a password. It can only be typed there."
          : this.#asking
            ? "Whoever is there is asked whether you may use this computer."
            : "This computer shows its user something private.",
    );
    this.#waitingCancel.enabled(true).hidden(!password || !this.#control);
  }

  #playRemoteAudio(frame: RemoteAudioFrame): void {
    if (this.#closed || !this.#audioEnabled) return;
    try {
      this.#audioStream ??= createUntappedPcmStream();
      this.#audioStream.play(frame.sampleRate, frame.pcm);
    } catch {
      // Unbound audio host or suspended browser gesture; ignore best-effort audio.
    }
  }

  #closeAudioStream(): void {
    try {
      this.#audioStream?.close();
    } catch {
      // Already closed.
    }
    this.#audioStream = null;
  }

  #requestScreenPointerLock(): void {
    if (this.#screen.lifecycle === "mounted") this.#screen.requestPointerLock();
  }

  #exitScreenPointerLock(): void {
    if (this.#screen.lifecycle === "mounted") this.#screen.exitPointerLock();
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
    this.#asking = this.#connection?.requestControl() ?? false;
    if (this.#asking) this.#reportStatus("Waiting for host to approve control…");
  }

  /**
   * Keeps every key for the host while the picture has the focus and may use
   * them: it is asked before the desktop's own shortcuts. What opens over it (a
   * dialog, a menu) is asked before it, and takes the focus too.
   */
  #syncKeyboard(): void {
    const has = this.#control && this.#screenFocused;
    if (has === (this.#returnKeyboard !== null)) return;
    if (has) {
      this.#returnKeyboard =
        this.environment?.services.keyboard.push("remote-desktop", (event) => {
          this.#key(event);
          return true;
        }) ?? (() => {});
    } else {
      const back = this.#returnKeyboard;
      this.#returnKeyboard = null;
      back?.();
      // Their releases are heard here no more.
      const held = [...this.#heldKeys.values()];
      this.#heldKeys.clear();
      for (const key of held)
        this.#sendKey({
          ...key,
          kind: "up",
          repeat: false,
          composing: false,
          shift: false,
          alt: false,
          ctrl: false,
          meta: false,
        });
    }
    this.#reportView();
  }

  #key(event: ScreenKey): void {
    const id = event.code || event.key;
    if (event.kind === "down") {
      if (!event.composing) {
        if (chordMatches(leaveChord, event)) {
          this.#leaveScreen();
          return;
        }
        // Where the browser holds the pointer it takes this Escape itself.
        if (event.key === "Escape" && this.#pointerLocked) {
          this.#unlockPointer();
          return;
        }
        // The notice's own, unless it was meant for what the notice covered.
        if (event.key === "Escape" && this.#waits) {
          if (!event.repeat && performance.now() - this.#waitsSince >= NOTICE_DELAY)
            this.#cancelQuestion();
          return;
        }
      }
      // The rest of a press that was not sent.
      if (event.repeat && !this.#heldKeys.has(id)) return;
      this.#heldKeys.set(id, event);
    } else if (!this.#heldKeys.delete(id) && event.code) return;
    this.#sendKey(event);
  }

  #sendKey(event: ScreenKey): void {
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
  }

  #unlockPointer(): void {
    if (!this.#pointerLocked) return;
    this.#exitScreenPointerLock();
    this.#pointerLocked = false;
    this.#connection?.reportPointerLock(false);
    this.#changed();
  }

  /** Lets the pointer go and gives the keyboard to the toolbar. */
  #leaveScreen(): void {
    this.#unlockPointer();
    if (!windowSystem(this.#window).focusToolbar()) this.#screen.blur();
  }

  releaseControl(): void {
    if (this.#pointerLocked) {
      this.#exitScreenPointerLock();
      this.#pointerLocked = false;
    }
    this.#connection?.releaseControl();
  }

  toggleClipboardSync(): void {
    this.#clipboardSync = !this.#clipboardSync;
    this.#changed();
  }

  async sendClipboard(): Promise<boolean> {
    if (!this.canSendClipboard) return false;
    let text: string | null = null;
    try {
      text = await readSystemClipboard();
    } catch {
      text = null;
    }
    const payload = text || getClipboardText();
    if (!payload) return false;
    const sent = this.#connection?.sendClipboard(payload) ?? false;
    if (sent) this.#reportStatus("Sent clipboard text to remote desktop");
    return sent;
  }

  requestResize(width: number, height: number): boolean {
    if (!this.canResizeHost) return false;
    return this.#connection?.requestDisplayResize(width, height) ?? false;
  }

  toggleAudio(): void {
    this.#audioEnabled = !this.#audioEnabled;
    if (!this.#audioEnabled) this.#closeAudioStream();
    this.#changed();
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
        if (!this.#promptLifetime.signal.aborted) this.#reportStatus(errorText(error));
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
    if (this.#pointerLocked) {
      this.#exitScreenPointerLock();
      this.#pointerLocked = false;
    }
    this.#closeAudioStream();
    this.#connection?.close();
    this.#connection = null;
    this.#stopHosts?.();
    this.#stopHosts = null;
    this.#releaseDirectory?.();
    this.#releaseDirectory = null;
    this.#frame = null;
    this.#hostCaps = null;
    this.#control = false;
    this.#heldPointers.clear();
    this.#heldKeys.clear();
    this.#syncKeyboard();
    this.#changed();
    if (notify) for (const handler of this.#closeHandlers) handler(reason);
  }

  #showFrame(frame: RemoteFrame): void {
    this.#frame = frame;
    this.#screen.backing(frame.pixels.width, frame.pixels.height);
    if (!this.#fit) this.#screen.w(frame.pixels.width).h(frame.pixels.height);
    blitCanvasPixels(this.#screen, frame.pixels, 0, 0);
    this.#changed();
    this.#reportView();
  }

  #reportView(): void {
    const frame = this.#frame;
    if (!frame) return;
    const streamSize =
      frame.pixels.width === frame.logicalWidth && frame.pixels.height === frame.logicalHeight
        ? ""
        : ` · stream ${String(frame.pixels.width)} × ${String(frame.pixels.height)}`;
    const viewers =
      this.#hostCaps && this.#hostCaps.viewers > 1
        ? ` · ${String(this.#hostCaps.viewers)} viewers`
        : "";
    // First, so that a narrow status bar does not cut it off.
    const way = this.#returnKeyboard
      ? ` · ${formatShortcut(LEAVE_CHORD)} returns the keyboard`
      : "";
    this.#reportStatus(
      `${this.#control ? "Controlling" : "Viewing"}${way} · ${String(frame.logicalWidth)} × ${String(frame.logicalHeight)}${streamSize}${viewers} · frame ${String(frame.number)}`,
    );
  }

  #setControl(value: boolean): void {
    if (this.#control && !value) {
      if (this.#pointerLocked) {
        this.#exitScreenPointerLock();
        this.#pointerLocked = false;
      }
      for (const handler of this.#controlLostHandlers) handler();
    }
    this.#control = value;
    this.#asking = false;
    if (!value) {
      this.#heldPointers.clear();
      this.#heldKeys.clear();
    }
    if (this.#waits) this.#showWaits({ ...this.#waits, refused: false });
    this.#changed();
    this.#reportStatus(value ? "Controlling remote desktop" : "Viewing remote desktop");
    this.#syncKeyboard();
  }

  #bindInput(): void {
    const screen = this.#screen;
    screen.onPointerLockChange((locked) => {
      this.#pointerLocked = locked;
      this.#connection?.reportPointerLock(locked);
      this.#changed();
    });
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
        !!held || this.#pointerLocked,
      );
      if (!point && !held && !this.#pointerLocked) return;
      if (point) this.#lastHostPoint = point;
      // Hover is separate so another local pointer cannot move a remote drag.
      let id = held?.id ?? 0;
      if (event.phase === "down") {
        const downPoint = point ?? (this.#pointerLocked ? this.#lastHostPoint : null);
        if (!downPoint || held) return;
        const inUse = new Set(Array.from(this.#heldPointers.values(), (pointer) => pointer.id));
        const available = Array.from({ length: 16 }, (_, index) => index + 1).find(
          (candidate) => !inUse.has(candidate),
        );
        if (!available) return;
        id = available;
        this.#heldPointers.set(event.pointerId, { id, last: downPoint });
        screen.focus();
      } else if (held && point) held.last = point;
      const position = point ?? held?.last ?? (this.#pointerLocked ? this.#lastHostPoint : null);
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
    screen.onFocusChange((focused) => {
      this.#screenFocused = focused;
      this.#syncKeyboard();
    });
    // Where the desktop's key stack is not asked first (`#syncKeyboard`).
    screen.onKeyStroke((event) => {
      if (!this.#control) return;
      this.#key(event);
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
