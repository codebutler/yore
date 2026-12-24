/**
 * Remote Desktop discovery and viewer controls for Wrench programs. The
 * program owns its window chrome; each viewer owns its transport and input.
 *
 * @wren-service
 */
import { Widget, Window } from "../gui/toolkit.ts";
import { currentWebAccess } from "../gui/internal/web-access.ts";
import { UNPROVEN } from "../system/yorenet/internal/peer-proof.ts";
import { acquireRemoteDesktopDirectory } from "./remote-desktop-directory.ts";
import { parseRemoteDesktopAddress, type RemoteDesktopAddress } from "./remote-desktop-address.ts";
import { RemoteDesktopSurface } from "./remote-desktop-surface.ts";

/** Parses a host key, npub, or Remote Desktop invite link. */
export function resolveRemoteDesktopAddress(value: string): RemoteDesktopAddress | null {
  return parseRemoteDesktopAddress(value);
}

/** A host advertisement formatted for a picker list. */
export interface RemoteDesktopHostItem {
  /** The public key used to connect to this desktop. */
  readonly key: string;
  /** The host's advertised display name. */
  readonly name: string;
  /** A short key hint shown alongside the display name, or why this desktop
   *  cannot be used: it needs a newer Yore, or did not prove its key. */
  readonly detail: string;
}

/** A shared, verified list of desktops advertising on YoreNet. */
export class RemoteDesktopDiscovery {
  #release: (() => void) | null = null;
  #stopHosts: (() => void) | null = null;
  #closed = false;
  // Whether the program that made it may use the network; null: it may.
  readonly #access = currentWebAccess();
  #hosts: readonly RemoteDesktopHostItem[] = [];
  readonly #handlers = new Set<(hosts: readonly RemoteDesktopHostItem[]) => void>();

  /** A picker that has not yet joined the shared discovery room. */
  // oxlint-disable-next-line typescript/no-useless-constructor -- The Wren generator reads this explicit declaration to expose `new`.
  constructor() {}

  /** Begins watching advertisements; a viewer may outlive this picker. */
  async start(): Promise<void> {
    const isClosed = () => this.#closed;
    const isStarted = () => this.#release !== null;
    if (isClosed() || isStarted()) return;
    await this.#access?.check();
    if (isClosed() || isStarted()) return;
    const lease = await acquireRemoteDesktopDirectory();
    const { directory } = lease;
    const release = lease.release.bind(lease);
    if (isClosed()) {
      release();
      return;
    }
    this.#release = release;
    this.#stopHosts = directory.onHosts((hosts) => {
      this.#hosts = hosts.map((host) => ({
        key: host.pubkey,
        name: host.name,
        detail: host.unproven ? UNPROVEN[host.unproven].label : `${host.pubkey.slice(0, 12)}…`,
      }));
      for (const handler of this.#handlers) handler(this.#hosts);
    });
  }

  /** Calls back immediately, then on each verified discovery change. */
  onHosts(handler: (hosts: readonly RemoteDesktopHostItem[]) => void): this {
    this.#handlers.add(handler);
    handler(this.#hosts);
    return this;
  }

  /** Stops watching and releases this picker’s directory lease. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopHosts?.();
    this.#stopHosts = null;
    this.#release?.();
    this.#release = null;
    this.#handlers.clear();
  }
}

class ViewerPane extends Widget {
  constructor(onMount: () => void) {
    super("box");
    this.fill().minW(0).minH(0);
    this.afterMount(onMount);
  }
}

/**
 * One pinned Remote Desktop connection as a Canvas-backed retained widget.
 * Add it to any pane, then open a host key, npub, or invite link. It discovers
 * the host, asks for approval, displays frames, sends input, and disposes the
 * connection when removed.
 *
 */
export class RemoteDesktopViewer {
  readonly #root: ViewerPane;
  #address: string | null = null;
  // Whether the program that made it may use the network; null: it may.
  readonly #access = currentWebAccess();
  #surface: RemoteDesktopSurface | null = null;
  #status = "Waiting for a desktop address…";
  readonly #statusHandlers = new Set<(text: string) => void>();
  readonly #closeHandlers = new Set<(reason: string) => void>();
  readonly #changeHandlers = new Set<() => void>();
  readonly #controlLostHandlers = new Set<() => void>();

  /** An empty viewer; add it to a pane before opening an address. */
  constructor() {
    this.#root = new ViewerPane(() => {
      this.#mountSurface();
    });
  }

  /** The retained widget to put in a document pane. */
  widget(): Widget {
    return this.#root;
  }

  #ownerWindow(): Window | null {
    for (let node = this.#root.parent; node; node = node.parent)
      if (node instanceof Window) return node;
    return null;
  }

  #say(text: string): void {
    this.#status = text;
    for (const handler of this.#statusHandlers) handler(text);
  }

  #mountSurface(): void {
    if (this.#surface || !this.#address) return;
    const address = parseRemoteDesktopAddress(this.#address);
    const owner = this.#ownerWindow();
    if (!address || !owner) return;
    if (this.#access && !this.#access.granted) {
      this.#access.check().then(
        () => {
          this.#mountSurface();
        },
        () => {
          this.#say("This program may not use the network.");
        },
      );
      return;
    }
    this.#surface = new RemoteDesktopSurface(owner, address.key, address.invite)
      .onStatus((text) => {
        this.#say(text);
      })
      .onClose((reason) => {
        for (const handler of this.#closeHandlers) handler(reason);
      })
      .onChange(() => {
        for (const handler of this.#changeHandlers) handler();
      })
      .onControlLost(() => {
        for (const handler of this.#controlLostHandlers) handler();
      });
    this.#root.child(this.#surface);
    this.#surface.connect();
  }

  /** Opens one address; returns false for invalid input or an already opened viewer. */
  open(address: string): boolean {
    if (this.#address || !parseRemoteDesktopAddress(address)) return false;
    this.#address = address;
    this.#mountSurface();
    return true;
  }

  /** Whether a host frame has arrived. */
  get hasFrame(): boolean {
    return this.#surface?.hasFrame ?? false;
  }

  /** Whether the host has granted input control. */
  get controlling(): boolean {
    return this.#surface?.controlling ?? false;
  }

  /** Whether the received image fits the pane. */
  get fitting(): boolean {
    return this.#surface?.fitting ?? true;
  }

  /** Whether pointer lock is currently forwarded to this viewer. */
  get pointerLocked(): boolean {
    return this.#surface?.pointerLocked ?? false;
  }

  /** How many viewers are currently connected to the host. */
  get viewerCount(): number {
    return this.#surface?.viewerCount ?? 0;
  }

  /** Whether this viewer can push local clipboard text to the host. */
  get canSendClipboard(): boolean {
    return this.#surface?.canSendClipboard ?? false;
  }

  /** Whether incoming host clipboard sync is enabled on this viewer. */
  get clipboardSync(): boolean {
    return this.#surface?.clipboardSync ?? false;
  }

  /** Whether the host permits virtual display resize requests from this viewer. */
  get canResizeHost(): boolean {
    return this.#surface?.canResizeHost ?? false;
  }

  /** Whether the host is forwarding desktop audio. */
  get canStreamAudio(): boolean {
    return this.#surface?.canStreamAudio ?? false;
  }

  /** Whether remote audio playback is unmuted on this viewer. */
  get audioEnabled(): boolean {
    return this.#surface?.audioEnabled ?? false;
  }

  /** Reports connection and frame status, immediately and on change. */
  onStatus(handler: (text: string) => void): this {
    this.#statusHandlers.add(handler);
    handler(this.#status);
    return this;
  }

  /** Reports a finished or rejected connection. */
  onClose(handler: (reason: string) => void): this {
    this.#closeHandlers.add(handler);
    return this;
  }

  /** Reports toolbar-relevant state changes. */
  onChange(handler: () => void): this {
    this.#changeHandlers.add(handler);
    return this;
  }

  /** Reports that control has ended, whichever side ended it. */
  onControlLost(handler: () => void): this {
    this.#controlLostHandlers.add(handler);
    return this;
  }

  /** Requests control, or releases an active grant. */
  requestOrReleaseControl(): void {
    this.#surface?.requestOrReleaseControl();
  }

  /** Prompts for a special key or key chord. */
  sendKey(): void {
    this.#surface?.sendKey();
  }

  /** Toggles fit and actual-pixel display. */
  toggleDisplay(): void {
    this.#surface?.toggleDisplay();
  }

  /** Toggles accepting clipboard updates pushed from the host. */
  toggleClipboardSync(): void {
    this.#surface?.toggleClipboardSync();
  }

  /** Sends this desktop's current clipboard text to the controlled host. */
  async sendClipboard(): Promise<boolean> {
    return (await this.#surface?.sendClipboard()) ?? false;
  }

  /** Requests the host virtual display to resize to the given logical pixels. */
  requestResize(width: number, height: number): boolean {
    return this.#surface?.requestResize(width, height) ?? false;
  }

  /** Toggles playing forwarded host desktop audio. */
  toggleAudio(): void {
    this.#surface?.toggleAudio();
  }

  /** Ends the session and asks its tab to close. */
  disconnect(): void {
    this.#surface?.disconnect();
  }

  /** Removes the pane and releases its session. */
  dispose(): void {
    this.#root.dispose();
  }
}
