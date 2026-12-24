/** Attended Remote Desktop discovery and viewing over YoreNet. */
import { shownName } from "../std/shown-name.ts";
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
import { UNPROVEN, type PeerProof } from "../system/yorenet/internal/peer-proof.ts";
import { onlyProven, type SessionRoom } from "./internal/room-proof.ts";
import {
  acquireRemoteDesktopLobby,
  proveRemoteDesktopRoom,
} from "./remote-desktop/internal/lobby.ts";
import {
  remoteDesktopFramesDebug,
  remoteDesktopTransportDebug,
} from "./remote-desktop/internal/transport-debug.ts";
import { DesktopTileDecoder } from "../platform/desktop-tile-decoder.ts";
import { pcm16BytesToFloat32 } from "../platform/desktop-audio-tap.ts";
import {
  availableDesktopVideoCodecs,
  desktopVideoCodec,
  type DesktopVideoDecoderSession,
} from "../platform/desktop-video-codec.ts";
import {
  APP,
  VERSION,
  CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  MAX_CLIPBOARD_BYTES,
  MIN_DISPLAY_WIDTH,
  MIN_DISPLAY_HEIGHT,
  MAX_DISPLAY_WIDTH,
  MAX_DISPLAY_HEIGHT,
  MAX_PIXELS,
  HELLO_TAG,
  REQUEST_TAG,
  DECISION_TAG,
  BINDING_TAG,
  helloFields,
  requestFields,
  decisionFields,
  bindingFields,
  parseAudioFrameMeta,
  parseClipboardMessage,
  parseDisplayResizeResult,
  parseHello,
  parseHostCaps,
  parseHostGone,
  parseHostWaits,
  parseDecision,
  parseFrameMeta,
  parsePointerLockMessage,
  pngMatchesFrame,
  type Decision,
  type DisplayResizeResult,
  type FrameMeta,
  type HostCaps,
  type HostGone,
  type HostWaits,
  type Request,
  type SessionBinding,
} from "./remote-desktop/internal/protocol.ts";
export type {
  DisplayResizeResult,
  HostCaps,
  HostWaits,
} from "./remote-desktop/internal/protocol.ts";

export interface RemoteAudioFrame {
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly frames: number;
  readonly pcm: Float32Array<ArrayBuffer>[];
}

export interface RemoteDesktopConnectionExtensions {
  readonly onCapabilities?: (caps: HostCaps) => void;
  readonly onClipboard?: (text: string) => void;
  readonly onResizeResult?: (result: DisplayResizeResult) => void;
  readonly onPointerLockRequest?: (locked: boolean) => void;
  readonly onAudio?: (frame: RemoteAudioFrame) => void;
  /** The host asks its user something that is not shown, or no longer does. */
  readonly onWaits?: (waits: HostWaits) => void;
}

export interface RemoteHost {
  readonly name: string;
  readonly pubkey: string;
  readonly peerId: string;
  readonly lastSeen: number;
  /** Set for a computer that has not proven the key it announces: it is only
   *  listed. */
  readonly unproven?: "old" | "failed";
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
  readonly #room: SessionRoom;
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
  readonly #extensions: RemoteDesktopConnectionExtensions | undefined;
  #capabilities: HostCaps | null = null;
  #videoCodecName: string | null = null;
  #videoDecoder: DesktopVideoDecoderSession | null = null;
  #clipboardSendSeq = 0;
  #lastClipboardSeq = 0;
  #resizeSeq = 0;
  #lastAudioSeq = 0;
  readonly #endClient: () => void;

  constructor(
    room: SessionRoom,
    peer: string,
    sid: string,
    binding: SessionBinding,
    onFrame: (frame: RemoteFrame) => void,
    onClose: (reason: string) => void,
    onGrant: (control: boolean) => void = () => {},
    extensions?: RemoteDesktopConnectionExtensions,
  ) {
    this.#room = room;
    this.#peer = peer;
    this.#sid = sid;
    this.#binding = binding;
    this.#onFrame = onFrame;
    this.#onClose = onClose;
    this.#onGrant = onGrant;
    this.#extensions = extensions;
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
      if (!this.#control) this.#extensions?.onPointerLockRequest?.(false);
      this.#onGrant(this.#control);
    });
    room.channel("caps").onMessage(({ from, data }) => {
      if (from !== this.#peer || this.#isClosed()) return;
      const caps = parseHostCaps(data, this.#sid);
      if (!caps) return;
      this.#capabilities = caps;
      if (caps.videoCodec !== this.#videoCodecName) {
        this.#videoDecoder?.close();
        this.#videoDecoder = null;
        this.#videoCodecName = null;
        if (caps.videoCodec) {
          const codec = desktopVideoCodec(caps.videoCodec);
          if (codec) {
            try {
              const decoder = codec.createDecoder();
              if (decoder) {
                this.#videoDecoder = decoder;
                this.#videoCodecName = caps.videoCodec;
              }
            } catch (error) {
              console.warn("[remote-desktop] video decoder init failed", error);
            }
          }
        }
      }
      this.#extensions?.onCapabilities?.(caps);
    });
    room.channel("clip").onMessage(({ from, data }) => {
      if (from !== this.#peer || this.#isClosed()) return;
      const message = parseClipboardMessage(data, this.#sid);
      if (!message || message.seq <= this.#lastClipboardSeq) return;
      this.#lastClipboardSeq = message.seq;
      this.#extensions?.onClipboard?.(message.text);
    });
    room.channel("resize").onMessage(({ from, data }) => {
      if (from !== this.#peer || this.#isClosed()) return;
      const result = parseDisplayResizeResult(data, this.#sid);
      if (!result) return;
      this.#extensions?.onResizeResult?.(result);
    });
    room.channel("private").onMessage(({ from, data }) => {
      if (from !== this.#peer || this.#isClosed()) return;
      const waits = parseHostWaits(data, this.#sid);
      if (waits) this.#extensions?.onWaits?.(waits);
    });
    room.channel("ptrlock").onMessage(({ from, data }) => {
      if (from !== this.#peer || this.#isClosed()) return;
      const msg = parsePointerLockMessage(data, this.#sid);
      if (!msg) return;
      if (msg.locked && (!this.#control || msg.lease !== this.#controlLease)) {
        this.reportPointerLock(false);
        return;
      }
      this.#extensions?.onPointerLockRequest?.(msg.locked);
    });
    if (this.#extensions?.onAudio) {
      room.byteChannel("audio").onMessage(({ from, bytes, meta }) => {
        if (from !== this.#peer || this.#isClosed()) return;
        const parsed = parseAudioFrameMeta(meta, this.#sid);
        if (!parsed || parsed.seq <= this.#lastAudioSeq) return;
        const pcm = pcm16BytesToFloat32(bytes, parsed.channels, parsed.frames);
        if (!pcm) return;
        this.#lastAudioSeq = parsed.seq;
        this.#extensions?.onAudio?.({
          sampleRate: parsed.sampleRate,
          channels: parsed.channels,
          frames: parsed.frames,
          pcm,
        });
      });
    }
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
      if (from !== this.#peer) return;
      const why = parseHostGone(data, this.#sid);
      if (why) this.close(GONE[why]);
      else if (data === this.#sid) this.close("Host ended sharing");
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
        const codecs = availableDesktopVideoCodecs();
        const features = [
          "clipboard",
          "resize",
          "pointer-lock",
          ...(this.#extensions?.onAudio ? ["audio"] : []),
          ...(this.#extensions?.onWaits ? ["private"] : []),
          ...(codecs.length > 0 ? ["video"] : []),
        ];
        room.channel("caps").send(
          {
            sid: this.#sid,
            formats: ["tiles-deflate"],
            features,
            ...(codecs.length > 0 ? { codecs } : {}),
          },
          this.#peer,
        );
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

  get capabilities(): HostCaps | null {
    return this.#capabilities;
  }

  sendClipboard(text: string): boolean {
    if (this.#isClosed() || !this.#control || !text) return false;
    const mode = this.#capabilities?.clipboard ?? "off";
    if (mode !== "client-to-host" && mode !== "bidirectional") return false;
    if (new TextEncoder().encode(text).length > MAX_CLIPBOARD_BYTES) return false;
    this.#room.channel("clip").send(
      {
        v: VERSION,
        sid: this.#sid,
        seq: ++this.#clipboardSendSeq,
        text,
      },
      this.#peer,
    );
    return true;
  }

  requestDisplayResize(width: number, height: number): boolean {
    if (this.#isClosed() || !this.#control || !this.#controlLease) return false;
    if (!this.#capabilities?.resize) return false;
    const w = Math.round(width);
    const h = Math.round(height);
    if (
      !Number.isSafeInteger(w) ||
      !Number.isSafeInteger(h) ||
      w < MIN_DISPLAY_WIDTH ||
      w > MAX_DISPLAY_WIDTH ||
      h < MIN_DISPLAY_HEIGHT ||
      h > MAX_DISPLAY_HEIGHT ||
      w * h > MAX_PIXELS
    )
      return false;
    this.#room.channel("resize").send(
      {
        v: VERSION,
        sid: this.#sid,
        seq: ++this.#resizeSeq,
        lease: this.#controlLease,
        width: w,
        height: h,
      },
      this.#peer,
    );
    return true;
  }

  /** Has the host's question taken away, unanswered (`onWaits`). */
  dismiss(question: number): boolean {
    if (this.#isClosed() || !this.#control || !this.#controlLease) return false;
    this.#room
      .channel("private")
      .send({ v: VERSION, sid: this.#sid, lease: this.#controlLease, question }, this.#peer);
    return true;
  }

  reportPointerLock(locked: boolean): void {
    if (this.#isClosed()) return;
    if (locked && (!this.#control || !this.#controlLease)) return;
    this.#room.channel("ptrlock").send(
      {
        v: VERSION,
        sid: this.#sid,
        lease: this.#controlLease,
        locked,
      },
      this.#peer,
    );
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
      assembly.meta.codec !== meta.codec ||
      assembly.meta.keyframe !== meta.keyframe ||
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
      } else if (meta.encoding === "video") {
        if (
          !this.#videoDecoder ||
          meta.codec !== this.#videoCodecName ||
          (!meta.keyframe && meta.base !== this.#lastFrame)
        ) {
          this.#resync();
          return;
        }
        const decoded = await this.#videoDecoder.decode(
          payload,
          meta.width,
          meta.height,
          meta.keyframe === true,
        );
        if (this.#isClosed()) return;
        if (
          !decoded ||
          decoded.width !== meta.width ||
          decoded.height !== meta.height ||
          decoded.data.length !== meta.width * meta.height * 4
        ) {
          this.#resync();
          return;
        }
        pixels = decoded;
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
      if (meta.encoding === "png" || (meta.encoding === "video" && meta.keyframe))
        this.#resyncs = 0;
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
    this.#videoDecoder?.reset();
    this.#control = false;
    this.#controlLease = 0;
    this.#extensions?.onPointerLockRequest?.(false);
    this.#onGrant(false);
    this.#room.channel("resync").send({ sid: this.#sid, frame: this.#lastFrame }, this.#peer);
  }

  close(reason = "Disconnected"): void {
    if (this.#isClosed()) return;
    remoteDesktopFramesDebug("client-close", { reason, frame: this.#lastFrame });
    this.#closed = true;
    this.#tileDecoder.close();
    this.#videoDecoder?.close();
    this.#videoDecoder = null;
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

/** What the visitor reads when a visit ends that nobody ended. */
const GONE: Readonly<Record<HostGone, string>> = {
  away: "That desktop cannot be seen now. A visit ends when the screen there locks.",
  failed: "A picture of that desktop could not be sent.",
};

/** A discovery room can be leased by a picker or one or more viewer widgets. */
export class RemoteDesktopDirectory {
  readonly #room: Room;
  readonly #proof: PeerProof;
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

  private constructor(room: Room, proof: PeerProof, release: () => void) {
    this.#room = room;
    this.#proof = proof;
    this.#release = release;
    this.#unsubs.push(
      proof.onChange((peer) => {
        if (this.#hosts.has(peer)) this.#publish();
      }),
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
      return new RemoteDesktopDirectory(lease.room, lease.proof, lease.release.bind(lease));
    } catch (error) {
      lease.release();
      throw error;
    }
  }

  get hosts(): readonly RemoteHost[] {
    const heard = [...this.#hosts.values()];
    const proven = heard.filter((host) => this.#isHost(host));
    const keys = new Set(proven.map((host) => host.pubkey));
    const unproven = heard.flatMap((host): RemoteHost[] => {
      const standing = this.#proof.standing(host.peerId);
      if (keys.has(host.pubkey) || standing === "waiting") return [];
      return [{ ...host, unproven: standing === "old" ? "old" : "failed" }];
    });
    return [...proven, ...unproven].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Whether `host` is still here and proven to be its key's computer. */
  #isHost(host: RemoteHost): boolean {
    return (
      this.#hosts.get(host.peerId)?.pubkey === host.pubkey &&
      this.#proof.keyOf(host.peerId) === host.pubkey
    );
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
      name: shownName(hello.name),
      pubkey: hello.pubkey,
      peerId: hello.peerId,
      lastSeen: Date.now(),
    });
    this.#proof.ask(sender, hello.pubkey);
    this.#publish();
  }

  async connect(
    host: RemoteHost,
    onFrame: (frame: RemoteFrame) => void,
    onClose: (reason: string) => void,
    onGrant: (control: boolean) => void = () => {},
    invite?: string,
    signal?: AbortSignal,
    extensions?: RemoteDesktopConnectionExtensions,
  ): Promise<RemoteDesktopConnection> {
    const aborted = () => new Error("Remote Desktop request cancelled");
    if (signal?.aborted) throw aborted();
    if (invite && !/^[0-9a-f]{32}$/.test(invite))
      throw new Error("Remote Desktop invite is invalid");
    if (host.unproven) throw new Error(UNPROVEN[host.unproven].reason);
    if (this.#isClosed() || !this.#room.joined || !this.#isHost(host))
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
    if (!this.#isHost(host)) throw new Error("Remote host is no longer available");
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
      if (!this.#isHost(host)) throw new Error("Remote host is no longer available");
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
      if (this.#isClosed() || signal?.aborted || !this.#isHost(host)) {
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
      if (this.#isClosed() || signal?.aborted || !this.#isHost(host)) {
        room.leave();
        throw signal?.aborted
          ? aborted()
          : new Error(
              this.#isClosed()
                ? "Remote Desktop directory closed"
                : "Remote host is no longer available",
            );
      }
      let connection: RemoteDesktopConnection | null = null;
      const session = onlyProven(
        room,
        proveRemoteDesktopRoom(room, decision.sid),
        host.peerId,
        host.pubkey,
        (why) => connection?.close(UNPROVEN[why].reason),
      );
      connection = new RemoteDesktopConnection(
        session,
        host.peerId,
        decision.sid,
        { ...bindingBody, sig: bindingSig },
        onFrame,
        onClose,
        onGrant,
        extensions,
      );
      return connection;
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
