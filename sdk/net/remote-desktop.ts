/** Attended Remote Desktop discovery and viewing over YoreNet. */
import type {
  DesktopKeySample,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../platform/desktop-input-routing.ts";
export type {
  DesktopKeySample,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../platform/desktop-input-routing.ts";
import { join, type Room } from "./rooms.ts";
import { loadOrCreate } from "../system/identity/internal/keys.ts";
import { signSystem, verifySystem } from "../system/identity/internal/system-signature.ts";
import { desktopImageDecoder } from "../platform/desktop-image.ts";
import type { CanvasPixels } from "../platform/renderer/canvas-values-contract.ts";
import type { JsonValue } from "../std/json-value.ts";
import { beginRemoteDesktopClient } from "../system/remote-desktop/internal/client-activity.ts";
import { acquireRemoteDesktopLobby } from "./remote-desktop/internal/lobby.ts";
import {
  remoteDesktopFramesDebug,
  remoteDesktopTransportDebug,
} from "./remote-desktop/internal/transport-debug.ts";
import { DesktopTileDecoder } from "../platform/desktop-tile-decoder.ts";
import {
  APP,
  VERSION,
  CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  HELLO_TAG,
  REQUEST_TAG,
  DECISION_TAG,
  BINDING_TAG,
  helloFields,
  requestFields,
  decisionFields,
  bindingFields,
  parseHello,
  parseDecision,
  parseFrameMeta,
  pngMatchesFrame,
  type Decision,
  type FrameMeta,
  type Request,
  type SessionBinding,
} from "./remote-desktop/internal/protocol.ts";

export interface RemoteHost {
  readonly name: string;
  readonly pubkey: string;
  readonly peerId: string;
  readonly lastSeen: number;
}

export interface RemoteFrame {
  readonly pixels: CanvasPixels;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly number: number;
}

interface Assembly {
  readonly meta: FrameMeta;
  readonly chunks: Array<Uint8Array | undefined>;
  received: number;
  bytes: number;
  readonly startedAt: number;
  timer: ReturnType<typeof setTimeout>;
}

export class RemoteDesktopConnection {
  readonly #room: Room;
  readonly #peer: string;
  readonly #sid: string;
  readonly #binding: SessionBinding;
  readonly #onFrame: (frame: RemoteFrame) => void;
  readonly #onClose: (reason: string) => void;
  #assembly: Assembly | null = null;
  #decoding = false;
  #decodeTimer: ReturnType<typeof setTimeout> | null = null;
  #clearDecodeTimer(): void {
    if (this.#decodeTimer) clearTimeout(this.#decodeTimer);
    this.#decodeTimer = null;
  }
  #lastFrame = 0;
  #discardThroughFrame = 0;
  #pixels: CanvasPixels | null = null;
  readonly #tileDecoder = new DesktopTileDecoder();
  #resyncs = 0;
  #inputSequence = 0;
  #closed = false;
  #isClosed(): boolean {
    return this.#closed;
  }
  #readyTimer: ReturnType<typeof setInterval> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #lastPong = performance.now();
  #unansweredPings = 0;
  #control = false;
  #controlLease = 0;
  #onGrant: (control: boolean) => void;
  readonly #endClient: () => void;

  constructor(
    room: Room,
    peer: string,
    sid: string,
    binding: SessionBinding,
    onFrame: (frame: RemoteFrame) => void,
    onClose: (reason: string) => void,
    onGrant: (control: boolean) => void = () => {},
  ) {
    this.#room = room;
    this.#peer = peer;
    this.#sid = sid;
    this.#binding = binding;
    this.#onFrame = onFrame;
    this.#onClose = onClose;
    this.#onGrant = onGrant;
    this.#endClient = beginRemoteDesktopClient();
    room.channel("grant").onMessage(({ from, data }) => {
      if (
        from !== this.#peer ||
        this.#isClosed() ||
        !data ||
        typeof data !== "object" ||
        Array.isArray(data)
      )
        return;
      const grant = data as Record<string, unknown>;
      if (
        grant.sid !== this.#sid ||
        typeof grant.control !== "boolean" ||
        !Number.isSafeInteger(grant.lease) ||
        (grant.lease as number) < 0 ||
        (grant.control && (grant.lease as number) < 1)
      )
        return;
      this.#control = grant.control;
      this.#controlLease = this.#control ? (grant.lease as number) : 0;
      this.#onGrant(this.#control);
    });
    room.byteChannel("pixels").onMessage(({ from, bytes, meta }) => {
      if (from !== this.#peer || this.#isClosed()) return;
      if (this.#decoding) {
        this.close("Overlapping frame");
        return;
      }
      const parsed = parseFrameMeta(meta, this.#sid);
      if (!parsed || bytes.length > CHUNK_BYTES || bytes.length === 0) {
        this.close("Invalid frame");
        return;
      }
      void this.#chunk(parsed, bytes);
    });
    room.onLeave((peerId) => {
      if (peerId === this.#peer) this.close("Host disconnected");
    });
    room.channel("close").onMessage(({ from, data }) => {
      if (from === this.#peer && data === this.#sid) this.close("Host ended sharing");
    });
    room.channel("pong").onMessage(({ from, data }) => {
      if (from === this.#peer && data === this.#sid && !this.#isClosed()) {
        this.#lastPong = performance.now();
        this.#unansweredPings = 0;
        remoteDesktopTransportDebug("client-pong");
      }
    });
    const ready = () => {
      if (!this.#isClosed() && this.#lastFrame === 0) {
        room.channel("caps").send({ sid: this.#sid, formats: ["tiles-deflate"] }, this.#peer);
        room.channel("bind").send(this.#binding as unknown as JsonValue, this.#peer);
        room.channel("ready").send(this.#sid, this.#peer);
      }
    };
    room.onJoin((peerId) => {
      if (peerId === this.#peer) ready();
    });
    if (room.peers().includes(this.#peer)) ready();
    this.#readyTimer = setInterval(ready, 500);
    this.#pingTimer = setInterval(() => {
      if (this.#isClosed()) return;
      const silence = performance.now() - this.#lastPong;
      // Count actual unanswered probes. A suspended browser/native process
      // may run one delayed timer after waking; elapsed wall time alone must
      // not turn that single tick into a false transport failure.
      // A reliable data channel can stall every stream while a multipart
      // frame retransmits. Let its bounded resync and the host's 30-second
      // ACK deadline run before treating missing pongs as a dead connection.
      const probeLimit = this.#assembly || this.#resyncs ? 35 : 10;
      if (this.#lastFrame && this.#unansweredPings >= probeLimit) {
        remoteDesktopTransportDebug("client-timeout", {
          silence,
          probes: this.#unansweredPings,
          limit: probeLimit,
          frame: this.#lastFrame,
        });
        this.close("Host connection timed out");
        return;
      }
      if (this.#control && this.#unansweredPings >= 4) this.releaseControl();
      remoteDesktopTransportDebug("client-ping", {
        silence,
        probes: this.#unansweredPings,
        frame: this.#lastFrame,
      });
      this.#unansweredPings++;
      room.channel("ping").send(this.#sid, this.#peer);
    }, 1000);
  }

  get control(): boolean {
    return this.#control;
  }

  requestControl(): boolean {
    if (this.#isClosed() || !this.#lastFrame) return false;
    this.#room.channel("ctrlreq").send(this.#sid, this.#peer);
    return true;
  }

  releaseControl(): void {
    if (this.#isClosed()) return;
    // A request may still be waiting in the host's consent sheet. Sending
    // ctrlrel without a grant cancels that request when the viewer is hidden.
    if (this.#control) {
      this.cancelComposition();
      this.#control = false;
      this.#controlLease = 0;
      this.#onGrant(false);
    }
    this.#room.channel("ctrlrel").send(this.#sid, this.#peer);
  }

  pointer(sample: DesktopPointerSample): void {
    this.#sendInput("pointer", sample);
  }

  wheel(sample: DesktopWheelSample): void {
    this.#sendInput("wheel", sample);
  }

  key(sample: DesktopKeySample): void {
    this.#sendInput("key", sample);
  }

  text(value: string): void {
    if (value && new TextEncoder().encode(value).length <= 4096)
      this.#sendInput("text", { text: value });
  }

  preedit(text: string, start: number, length: number): void {
    if (
      new TextEncoder().encode(text).length <= 4096 &&
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(length) &&
      start >= 0 &&
      length >= 0 &&
      start + length <= text.length
    )
      this.#sendInput("preedit", { text, start, length });
  }

  cancelComposition(): void {
    this.#sendInput("cancel-composition", {});
  }

  #sendInput(
    type: "pointer" | "wheel" | "key" | "text" | "preedit" | "cancel-composition",
    sample:
      | DesktopPointerSample
      | DesktopWheelSample
      | DesktopKeySample
      | { readonly text: string }
      | { readonly text: string; readonly start: number; readonly length: number }
      | Record<string, never>,
  ): void {
    if (!this.#control || !this.#controlLease || this.#isClosed() || !this.#lastFrame) return;
    this.#room.channel("input").send(
      {
        sid: this.#sid,
        frame: this.#lastFrame,
        seq: ++this.#inputSequence,
        lease: this.#controlLease,
        type,
        sample:
          "modifiers" in sample && sample.modifiers
            ? { ...sample, modifiers: { ...sample.modifiers } }
            : { ...sample },
      } as unknown as JsonValue,
      this.#peer,
    );
  }

  async #chunk(meta: FrameMeta, bytes: Uint8Array): Promise<void> {
    if (meta.frame <= this.#lastFrame || meta.frame <= this.#discardThroughFrame) return;
    let assembly = this.#assembly;
    if (!assembly) {
      assembly = {
        meta,
        chunks: Array.from({ length: meta.parts }),
        received: 0,
        bytes: 0,
        startedAt: performance.now(),
        timer: setTimeout(() => {
          const pending = this.#assembly;
          if (this.#isClosed() || !pending || pending.meta.frame !== meta.frame) return;
          remoteDesktopFramesDebug("client-frame-timeout", {
            frame: pending.meta.frame,
            received: pending.received,
            parts: pending.meta.parts,
            bytes: pending.bytes,
            length: pending.meta.length,
            elapsedMs: Math.round(performance.now() - pending.startedAt),
          });
          clearTimeout(pending.timer);
          this.#assembly = null;
          this.#discardThroughFrame = Math.max(this.#discardThroughFrame, meta.frame);
          this.#resync();
        }, 20_000),
      };
      this.#assembly = assembly;
      remoteDesktopFramesDebug("client-frame-start", {
        frame: meta.frame,
        parts: meta.parts,
        length: meta.length,
      });
    }
    if (
      assembly.meta.frame !== meta.frame ||
      assembly.meta.encoding !== meta.encoding ||
      assembly.meta.base !== meta.base ||
      assembly.meta.parts !== meta.parts ||
      assembly.meta.length !== meta.length ||
      assembly.meta.width !== meta.width ||
      assembly.meta.height !== meta.height ||
      assembly.meta.logicalWidth !== meta.logicalWidth ||
      assembly.meta.logicalHeight !== meta.logicalHeight ||
      assembly.chunks[meta.part]
    ) {
      this.close("Inconsistent frame");
      return;
    }
    assembly.chunks[meta.part] = new Uint8Array(bytes);
    assembly.received++;
    assembly.bytes += bytes.length;
    if (meta.parts > 1)
      remoteDesktopFramesDebug("client-frame-part", {
        frame: meta.frame,
        part: meta.part,
        received: assembly.received,
        parts: meta.parts,
        bytes: assembly.bytes,
        elapsedMs: Math.round(performance.now() - assembly.startedAt),
      });
    if (assembly.bytes > MAX_IMAGE_BYTES || assembly.bytes > meta.length) {
      this.close("Frame exceeds limit");
      return;
    }
    if (assembly.received !== meta.parts) return;
    clearTimeout(assembly.timer);
    this.#assembly = null;
    if (assembly.bytes !== meta.length) {
      this.close("Frame length mismatch");
      return;
    }
    const payload = new Uint8Array(meta.length);
    let offset = 0;
    for (const chunk of assembly.chunks) {
      if (!chunk) {
        this.close("Incomplete frame");
        return;
      }
      payload.set(chunk, offset);
      offset += chunk.length;
    }
    const assembledAt = performance.now();
    this.#decoding = true;
    this.#decodeTimer = setTimeout(() => {
      this.close("Frame decode timed out");
    }, 5_000);
    try {
      let pixels: CanvasPixels;
      if (meta.encoding === "png") {
        if (!pngMatchesFrame(payload, meta.width, meta.height)) {
          this.close("Invalid PNG frame dimensions");
          return;
        }
        pixels = await desktopImageDecoder().decode(payload, meta.width, meta.height);
        if (this.#isClosed()) return;
        this.#tileDecoder.reset(pixels);
      } else {
        if (
          meta.base !== this.#lastFrame ||
          !this.#pixels ||
          this.#pixels.width !== meta.width ||
          this.#pixels.height !== meta.height
        ) {
          this.#resync();
          return;
        }
        const decoded = await this.#tileDecoder.apply(payload, meta.encoding);
        if (this.#isClosed()) return;
        if (!decoded) {
          this.#resync();
          return;
        }
        pixels = decoded;
      }
      if (this.#isClosed()) return;
      const decodedAt = performance.now();
      if (meta.encoding === "png") this.#resyncs = 0;
      this.#lastFrame = meta.frame;
      this.#lastPong = performance.now();
      this.#unansweredPings = 0;
      this.#pixels = pixels;
      if (this.#readyTimer) clearInterval(this.#readyTimer);
      this.#readyTimer = null;
      this.#onFrame({
        pixels,
        logicalWidth: meta.logicalWidth,
        logicalHeight: meta.logicalHeight,
        number: meta.frame,
      });
      const presentedAt = performance.now();
      remoteDesktopFramesDebug("client-frame", {
        frame: meta.frame,
        encoding: meta.encoding,
        width: meta.width,
        height: meta.height,
        logicalWidth: meta.logicalWidth,
        logicalHeight: meta.logicalHeight,
        bytes: meta.length,
        receiveDecodeMs: Math.round(presentedAt - assembly.startedAt),
        assembleMs: Math.round(assembledAt - assembly.startedAt),
        decodeMs: Math.round(decodedAt - assembledAt),
        presentMs: Math.round(presentedAt - decodedAt),
      });
      this.#room.channel("ack").send({ sid: this.#sid, frame: meta.frame }, this.#peer);
    } catch (error) {
      console.warn("[remote-desktop] decode failed", error);
      this.#resync();
    } finally {
      this.#clearDecodeTimer();
      this.#decoding = false;
    }
  }

  #resync(): void {
    if (this.#isClosed()) return;
    remoteDesktopFramesDebug("client-resync", { frame: this.#lastFrame, count: this.#resyncs + 1 });
    if (++this.#resyncs > 3) {
      this.close("Frame could not be recovered");
      return;
    }
    this.#pixels = null;
    this.#tileDecoder.reset(null);
    this.#control = false;
    this.#controlLease = 0;
    this.#onGrant(false);
    this.#room.channel("resync").send({ sid: this.#sid, frame: this.#lastFrame }, this.#peer);
  }

  close(reason = "Disconnected"): void {
    if (this.#isClosed()) return;
    remoteDesktopFramesDebug("client-close", { reason, frame: this.#lastFrame });
    this.#closed = true;
    this.#tileDecoder.close();
    const hadControl = this.#control;
    this.#control = false;
    this.#controlLease = 0;
    if (hadControl) this.#onGrant(false);
    if (this.#readyTimer) clearInterval(this.#readyTimer);
    if (this.#pingTimer) clearInterval(this.#pingTimer);
    this.#readyTimer = null;
    if (this.#assembly) clearTimeout(this.#assembly.timer);
    this.#assembly = null;
    if (this.#decodeTimer) clearTimeout(this.#decodeTimer);
    this.#decodeTimer = null;
    this.#room.channel("close").send(this.#sid, this.#peer);
    this.#room.leave();
    this.#endClient();
    this.#onClose(reason);
  }
}

/** A discovery room can be leased by a picker or one or more viewer widgets. */
export class RemoteDesktopDirectory {
  readonly #room: Room;
  readonly #release: () => void;
  readonly #unsubs: Array<() => void> = [];
  #closed = false;
  #isClosed(): boolean {
    return this.#closed;
  }
  readonly #hosts = new Map<string, RemoteHost>();
  readonly #helloRevisions = new Map<string, object>();
  readonly #listeners = new Set<(hosts: readonly RemoteHost[]) => void>();
  readonly #pending = new Map<
    string,
    {
      readonly host: RemoteHost;
      readonly nonce: string;
      readonly resolve: (decision: Decision) => void;
      readonly reject: (error: Error) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();
  readonly #expiry: ReturnType<typeof setInterval>;

  private constructor(room: Room, release: () => void) {
    this.#room = room;
    this.#release = release;
    this.#unsubs.push(
      room.channel("hello").onMessage(({ from, data }) => {
        void this.#hello(from, data);
      }),
      room.onLeave((peer) => {
        this.#unavailable(peer);
      }),
      room.channel("withdraw").onMessage(({ from, data }) => {
        if (data !== VERSION) return;
        this.#unavailable(from);
      }),
      room.channel("decide").onMessage(({ from, data }) => {
        const decision = parseDecision(data, from, room.peerId);
        if (!decision) return;
        const pending = this.#pending.get(decision.id);
        if (!pending || pending.host.peerId !== from || pending.nonce !== decision.nonce) return;
        clearTimeout(pending.timer);
        this.#pending.delete(decision.id);
        pending.resolve(decision);
      }),
    );
    this.#expiry = setInterval(() => {
      for (const [peer, host] of this.#hosts) {
        if (Date.now() - host.lastSeen <= 45_000) continue;
        this.#unavailable(peer);
      }
    }, 15_000);
  }

  static async open(): Promise<RemoteDesktopDirectory> {
    const lease = await acquireRemoteDesktopLobby();
    try {
      return new RemoteDesktopDirectory(lease.room, lease.release.bind(lease));
    } catch (error) {
      lease.release();
      throw error;
    }
  }

  get hosts(): readonly RemoteHost[] {
    return [...this.#hosts.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  onHosts(listener: (hosts: readonly RemoteHost[]) => void): () => void {
    this.#listeners.add(listener);
    listener(this.hosts);
    return () => this.#listeners.delete(listener);
  }

  #publish(): void {
    const hosts = this.hosts;
    for (const listener of this.#listeners) listener(hosts);
  }

  #unavailable(peer: string): void {
    this.#helloRevisions.set(peer, {});
    if (this.#helloRevisions.size > 512) {
      const oldest = this.#helloRevisions.keys().next();
      if (!oldest.done) this.#helloRevisions.delete(oldest.value);
    }
    for (const [id, pending] of this.#pending) {
      if (pending.host.peerId !== peer) continue;
      clearTimeout(pending.timer);
      this.#pending.delete(id);
      pending.reject(new Error("Remote host is no longer available"));
    }
    if (this.#hosts.delete(peer)) this.#publish();
  }

  async #hello(sender: string, data: unknown): Promise<void> {
    if (this.#isClosed()) return;
    const hello = parseHello(data, sender);
    if (!hello) return;
    const revision = {};
    this.#helloRevisions.set(sender, revision);
    // An invalid or departed peer must not grow the lifetime map without bound.
    if (this.#helloRevisions.size > 512) {
      const oldest = this.#helloRevisions.keys().next();
      if (!oldest.done) this.#helloRevisions.delete(oldest.value);
    }
    if (!(await verifySystem(hello.pubkey, HELLO_TAG, helloFields(hello), hello.sig))) {
      remoteDesktopTransportDebug("reject", { kind: "hello", reason: "bad signature" });
      return;
    }
    if (!this.#room.joined || this.#isClosed() || this.#helloRevisions.get(sender) !== revision)
      return;
    const identity = await loadOrCreate();
    if (
      this.#isClosed() ||
      this.#helloRevisions.get(sender) !== revision ||
      identity.nostrPubkey === hello.pubkey
    )
      return;
    this.#hosts.set(sender, {
      name: hello.name,
      pubkey: hello.pubkey,
      peerId: hello.peerId,
      lastSeen: Date.now(),
    });
    this.#publish();
  }

  async connect(
    host: RemoteHost,
    onFrame: (frame: RemoteFrame) => void,
    onClose: (reason: string) => void,
    onGrant: (control: boolean) => void = () => {},
    invite?: string,
    signal?: AbortSignal,
  ): Promise<RemoteDesktopConnection> {
    const aborted = () => new Error("Remote Desktop request cancelled");
    if (signal?.aborted) throw aborted();
    if (invite && !/^[0-9a-f]{32}$/.test(invite))
      throw new Error("Remote Desktop invite is invalid");
    if (
      this.#isClosed() ||
      !this.#room.joined ||
      this.#hosts.get(host.peerId)?.pubkey !== host.pubkey
    )
      throw new Error("Remote host is no longer available");
    const identity = await loadOrCreate();
    if (signal?.aborted) throw aborted();
    if (this.#isClosed()) throw new Error("Remote Desktop directory closed");
    const body: Omit<Request, "sig"> = {
      v: VERSION,
      id: crypto.randomUUID(),
      nonce: crypto.randomUUID(),
      from: this.#room.peerId,
      to: host.peerId,
      pubkey: identity.nostrPubkey,
      name: identity.screenName || "Yore user",
      ...(invite ? { invite } : {}),
    };
    const sig = await signSystem(identity.nostrPubkey, REQUEST_TAG, requestFields(body));
    if (signal?.aborted) throw aborted();
    if (this.#isClosed()) throw new Error("Remote Desktop directory closed");
    if (this.#hosts.get(host.peerId)?.pubkey !== host.pubkey)
      throw new Error("Remote host is no longer available");
    let requestSent = false;
    const response = new Promise<Decision>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(body.id);
        // Consent may outlive this request. Tell the host to dismiss its
        // prompt (or close a just-approved session) instead of orphaning it.
        if (requestSent)
          this.#room
            .channel("cancel")
            .send({ v: VERSION, id: body.id, nonce: body.nonce }, host.peerId);
        reject(new Error("Remote host did not answer"));
      }, 120_000);
      this.#pending.set(body.id, { host, nonce: body.nonce, resolve, reject, timer });
    });
    const cancel = () => {
      const pending = this.#pending.get(body.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.#pending.delete(body.id);
        pending.reject(aborted());
      }
      if (requestSent)
        this.#room
          .channel("cancel")
          .send({ v: VERSION, id: body.id, nonce: body.nonce }, host.peerId);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (signal?.aborted) cancel();
      else {
        requestSent = true;
        this.#room.channel("request").send({ ...body, sig }, host.peerId);
      }
      const decision = await response;
      if (signal?.aborted) throw aborted();
      if (this.#isClosed()) throw new Error("Remote Desktop directory closed");
      if (decision.pubkey !== host.pubkey) throw new Error("Remote host identity changed");
      if (
        !(await verifySystem(host.pubkey, DECISION_TAG, decisionFields(decision), decision.sig))
      ) {
        remoteDesktopTransportDebug("reject", { kind: "decision", reason: "bad signature" });
        throw new Error("Remote host proof is invalid");
      }
      if (signal?.aborted) throw aborted();
      if (this.#hosts.get(host.peerId)?.pubkey !== host.pubkey)
        throw new Error("Remote host is no longer available");
      if (!decision.ok)
        throw new Error(
          decision.reason === "busy"
            ? "Remote host is already sharing"
            : decision.reason === "unavailable"
              ? "Remote host cannot capture its desktop"
              : decision.reason === "expired"
                ? "Remote Desktop invite expired"
                : "Remote host declined the request",
        );
      const room = await join(decision.sid, { app: APP, password: decision.secret });
      if (
        this.#isClosed() ||
        signal?.aborted ||
        this.#hosts.get(host.peerId)?.pubkey !== host.pubkey
      ) {
        room.leave();
        throw signal?.aborted
          ? aborted()
          : new Error(
              this.#isClosed()
                ? "Remote Desktop directory closed"
                : "Remote host is no longer available",
            );
      }
      if (room.peerId !== body.from) {
        room.leave();
        throw new Error("Remote Desktop peer identity changed during private-room join");
      }
      const bindingBody: Omit<SessionBinding, "sig"> = {
        v: VERSION,
        sid: decision.sid,
        nonce: body.nonce,
        from: room.peerId,
        to: host.peerId,
        pubkey: identity.nostrPubkey,
      };
      let bindingSig: string;
      try {
        bindingSig = await signSystem(
          identity.nostrPubkey,
          BINDING_TAG,
          bindingFields(bindingBody),
        );
      } catch (error) {
        room.leave();
        throw error;
      }
      if (
        this.#isClosed() ||
        signal?.aborted ||
        this.#hosts.get(host.peerId)?.pubkey !== host.pubkey
      ) {
        room.leave();
        throw signal?.aborted
          ? aborted()
          : new Error(
              this.#isClosed()
                ? "Remote Desktop directory closed"
                : "Remote host is no longer available",
            );
      }
      return new RemoteDesktopConnection(
        room,
        host.peerId,
        decision.sid,
        { ...bindingBody, sig: bindingSig },
        onFrame,
        onClose,
        onGrant,
      );
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  close(): void {
    if (this.#isClosed()) return;
    this.#closed = true;
    clearInterval(this.#expiry);
    for (const unsubscribe of this.#unsubs.splice(0)) unsubscribe();
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Remote Desktop directory closed"));
    }
    this.#pending.clear();
    this.#release();
    this.#hosts.clear();
    this.#helloRevisions.clear();
    this.#listeners.clear();
  }
}
